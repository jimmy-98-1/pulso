begin;

create table if not exists pulso_private.live_rooms (
  code uuid primary key default gen_random_uuid(),
  host_id uuid not null references pulso_private.players(user_id) on delete cascade,
  challenge_id uuid not null references pulso_private.challenges(id),
  passage text not null,
  title text not null,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  starts_at timestamptz
);

create table if not exists pulso_private.live_pilots (
  room_code uuid references pulso_private.live_rooms(code) on delete cascade,
  user_id uuid references pulso_private.players(user_id) on delete cascade,
  ready boolean not null default false,
  progress integer not null default 0,
  abandoned boolean not null default false,
  duration_ms integer,
  errors integer,
  primary key(room_code,user_id)
);

alter table pulso_private.live_rooms enable row level security;
alter table pulso_private.live_pilots enable row level security;
revoke all on pulso_private.live_rooms,pulso_private.live_pilots from public,anon,authenticated;

create or replace function public.pulso_live_race(
  p_action text, p_code uuid default null, p_challenge_id uuid default null,
  p_progress integer default null, p_keystrokes text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pilot_id uuid := pulso_private.require_member();
  received_at timestamptz := clock_timestamp();
  room pulso_private.live_rooms;
  pilot pulso_private.live_pilots;
  track pulso_private.challenges;
  positions integer := 0;
  mistakes integer := 0;
  typed text;
  letter text;
  roster jsonb;
  length integer;
begin
  if p_action = 'create' then
    select * into track from pulso_private.challenges
    where id = p_challenge_id and league_edition = 2 and league_level is not null
      and received_at >= opens_at and received_at < closes_at;
    if not found then raise exception 'Ese texto ya no está disponible.'; end if;
    insert into pulso_private.live_rooms(host_id,challenge_id,passage,title)
    values(pilot_id,track.id,track.passage,track.title) returning * into room;
    insert into pulso_private.live_pilots(room_code,user_id) values(room.code,pilot_id);
  else
    if p_action in ('join','ready','start','leave') then
      select * into room from pulso_private.live_rooms where code = p_code for update;
    else
      select * into room from pulso_private.live_rooms where code = p_code;
    end if;
    if room.code is null then raise exception 'No se encontró la sala.'; end if;
    select * into pilot from pulso_private.live_pilots where room_code = room.code and user_id = pilot_id;

    if p_action = 'join' and pilot.user_id is null then
      if room.starts_at is not null or received_at >= room.expires_at then raise exception 'La sala ya está cerrada.'; end if;
      if (select count(*) from pulso_private.live_pilots where room_code = room.code) >= 3 then
        raise exception 'La sala ya tiene tres pilotos.';
      end if;
      insert into pulso_private.live_pilots(room_code,user_id) values(room.code,pilot_id);
    elsif pilot.user_id is null then
      raise exception 'Entra en la sala primero.' using errcode = '42501';
    elsif p_action = 'leave' then
      if room.starts_at is null then
        delete from pulso_private.live_pilots where room_code = room.code and user_id = pilot_id;
        if room.host_id = pilot_id then
          update pulso_private.live_rooms r set host_id = coalesce(
            (select user_id from pulso_private.live_pilots where room_code = r.code order by user_id limit 1),pilot_id),
            expires_at = case when exists(select 1 from pulso_private.live_pilots where room_code = r.code)
                              then r.expires_at else received_at end
          where r.code = room.code;
        end if;
      else
        update pulso_private.live_pilots set abandoned = true
        where room_code = room.code and user_id = pilot_id and duration_ms is null;
      end if;
      return '{}'::jsonb;
    elsif p_action = 'ready' then
      if room.starts_at is not null or received_at >= room.expires_at then raise exception 'La sala ya está cerrada.'; end if;
      update pulso_private.live_pilots set ready = not ready where room_code = room.code and user_id = pilot_id;
    elsif p_action = 'start' then
      if room.starts_at is not null or received_at >= room.expires_at or room.host_id <> pilot_id
        or (select count(*) from pulso_private.live_pilots where room_code = room.code) < 2
        or exists(select 1 from pulso_private.live_pilots where room_code = room.code and not ready)
      then raise exception 'Se necesitan al menos dos pilotos y todos deben estar listos.'; end if;
      update pulso_private.live_rooms set starts_at = clock_timestamp() + interval '4 seconds',
        expires_at = clock_timestamp() + interval '5 minutes 4 seconds'
      where code = room.code returning * into room;
    elsif p_action = 'finish' and pilot.duration_ms is null then
      if room.starts_at is null or received_at < room.starts_at or received_at >= room.expires_at or pilot.abandoned
      then raise exception 'El intento está fuera del tiempo de la carrera.' using errcode = '22023'; end if;
      length := char_length(room.passage);
      typed := normalize(p_keystrokes,NFC);
      if typed is null or char_length(typed) > 10000 or typed ~ '[[:cntrl:]]'
      then raise exception 'No se pudo validar el texto.' using errcode = '22023'; end if;
      foreach letter in array string_to_array(typed,null) loop
        if positions = length then raise exception 'El texto ya estaba completo.' using errcode = '22023'; end if;
        if letter = substr(room.passage,positions+1,1) then positions := positions + 1;
        else mistakes := mistakes + 1;
        end if;
      end loop;
      if positions <> length then raise exception 'Completa el texto para cruzar la meta.' using errcode = '22023'; end if;
      update pulso_private.live_pilots set duration_ms = greatest(1,round(extract(epoch from received_at-room.starts_at)*1000)::integer),
        errors = mistakes, progress = length
      where room_code = room.code and user_id = pilot_id and duration_ms is null and not abandoned;
    elsif p_action = 'sync' then
      if p_progress is not null and received_at >= room.starts_at and received_at < room.expires_at
        and not pilot.abandoned and pilot.duration_ms is null and p_progress > pilot.progress then
        update pulso_private.live_pilots set progress = greatest(progress,least(p_progress,char_length(room.passage)-1))
        where room_code = room.code and user_id = pilot_id and duration_ms is null and not abandoned;
      end if;
    elsif p_action not in ('join','finish') then
      raise exception 'Acción desconocida.';
    end if;
  end if;

  select jsonb_agg(jsonb_build_object('id',p.user_id,'name',u.display_name,'you',p.user_id=pilot_id,
    'ready',p.ready,'progress',p.progress,'abandoned',p.abandoned,'duration_ms',p.duration_ms,
    'errors',p.errors) order by p.duration_ms nulls last,u.display_name,p.user_id)
  into roster from pulso_private.live_pilots p join pulso_private.players u on u.user_id=p.user_id
  where p.room_code=room.code;
  return jsonb_build_object('code',room.code,'title',room.title,'is_host',room.host_id=pilot_id,
    'length',char_length(room.passage),'starts_ms',extract(epoch from room.starts_at)*1000,
    'expires_ms',extract(epoch from room.expires_at)*1000,'server_ms',extract(epoch from clock_timestamp())*1000,
    'passage',case when room.starts_at is not null then room.passage end,'pilots',roster);
end;
$$;

revoke all on function public.pulso_live_race(text,uuid,uuid,integer,text) from public,anon;
grant execute on function public.pulso_live_race(text,uuid,uuid,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
