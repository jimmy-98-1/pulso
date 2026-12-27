begin;

alter table pulso_private.live_rooms add column if not exists password_hash bytea;

create table if not exists pulso_private.live_join_limits (
  room_code uuid references pulso_private.live_rooms(code) on delete cascade,
  user_id uuid references pulso_private.players(user_id) on delete cascade,
  attempts integer not null,
  until_at timestamptz not null,
  primary key(room_code, user_id)
);
alter table pulso_private.live_join_limits enable row level security;
revoke all on pulso_private.live_join_limits from public, anon, authenticated;

create or replace function public.pulso_live_room(
  p_action text, p_code uuid default null, p_challenge_id uuid default null,
  p_progress integer default null, p_keystrokes text default null, p_password text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pilot_id uuid := pulso_private.require_member();
  room pulso_private.live_rooms;
  limit_row pulso_private.live_join_limits;
  result jsonb;
  now_at timestamptz := clock_timestamp();
begin
  if p_action = 'list' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('code',r.code,'title',r.title,'host',p.display_name,'count',roster.total)
        order by r.expires_at desc)
      from pulso_private.live_rooms r
      join pulso_private.players p on p.user_id=r.host_id and p.admitted
      cross join lateral (
        select count(*) total from pulso_private.live_pilots joined where joined.room_code=r.code
      ) roster
      where r.password_hash is not null and r.starts_at is null and r.expires_at>now_at
        and roster.total between 1 and 2
    ),'[]'::jsonb);
  end if;

  if p_action = 'create' then
    if p_password is null or char_length(p_password) not between 4 and 64 then
      raise exception 'Elige una contraseña de entre 4 y 64 caracteres.';
    end if;
    result := public.pulso_live_race('create',null,p_challenge_id);
    p_code := (result->>'code')::uuid;
    update pulso_private.live_rooms set password_hash=sha256(convert_to(p_code::text||p_password,'UTF8'))
    where code=p_code;
    return result;
  end if;

  if p_action not in ('join','ready','leave','sync','finish') or p_action is null then
    raise exception 'Acción desconocida.';
  end if;

  if p_action in ('join','ready','leave') then
    select * into room from pulso_private.live_rooms where code=p_code for update;
  end if;

  if p_action='join' then
    if room.code is null or room.password_hash is null or room.starts_at is not null or room.expires_at<=clock_timestamp() then
      raise exception 'La sala ya no está disponible.';
    end if;
    if not exists(select 1 from pulso_private.live_pilots where room_code=p_code and user_id=pilot_id) then
      select * into limit_row from pulso_private.live_join_limits where room_code=p_code and user_id=pilot_id;
      if limit_row.attempts>=5 and limit_row.until_at>now_at then
        return jsonb_build_object('error','Demasiados intentos. Espera un minuto y vuelve a probar.');
      end if;
      if p_password is null or char_length(p_password) not between 4 and 64
        or room.password_hash <> sha256(convert_to(p_code::text||p_password,'UTF8')) then
        insert into pulso_private.live_join_limits as limits(room_code,user_id,attempts,until_at)
        values(p_code,pilot_id,1,now_at+interval '1 minute')
        on conflict(room_code,user_id) do update set
          attempts=case when limits.until_at<=now_at then 1 else limits.attempts+1 end,
          until_at=case when limits.until_at<=now_at then excluded.until_at else limits.until_at end;
        return jsonb_build_object('error','La contraseña de la sala no coincide.');
      end if;
      delete from pulso_private.live_join_limits where room_code=p_code and user_id=pilot_id;
    end if;
  end if;

  result := public.pulso_live_race(p_action,p_code,p_challenge_id,p_progress,p_keystrokes);
  if p_action in ('ready','leave') and room.starts_at is null then
    now_at := clock_timestamp();
    update pulso_private.live_rooms r set starts_at=now_at+interval '5 seconds', expires_at=now_at+interval '5 minutes 5 seconds'
    where r.code=p_code and r.starts_at is null and r.expires_at>now_at
      and (select count(*) from pulso_private.live_pilots where room_code=p_code)>=2
      and not exists(select 1 from pulso_private.live_pilots where room_code=p_code and not ready);
    if found and p_action='ready' then
      return public.pulso_live_race('sync',p_code);
    end if;
  end if;
  return result;
end;
$$;

revoke all on function public.pulso_live_race(text,uuid,uuid,integer,text) from public,anon,authenticated;
revoke all on function public.pulso_live_room(text,uuid,uuid,integer,text,text) from public,anon;
grant execute on function public.pulso_live_room(text,uuid,uuid,integer,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
