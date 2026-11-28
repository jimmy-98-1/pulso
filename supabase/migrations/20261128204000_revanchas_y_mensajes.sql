begin;

-- Insert the cutoff once. Re-running this script never resets the scores again.
create table if not exists pulso_private.league_resets (
  event text primary key,
  starts_at timestamptz not null
);
alter table pulso_private.league_resets enable row level security;
revoke all on pulso_private.league_resets from public, anon, authenticated;
insert into pulso_private.league_resets values ('revanchas', clock_timestamp())
  on conflict (event) do nothing;

create or replace view pulso_private.current_league_attempts as
select a.* from pulso_private.attempts as a
where a.started_at >= (select max(r.starts_at) from pulso_private.league_resets as r);
revoke all on pulso_private.current_league_attempts from public, anon, authenticated;

alter table pulso_private.players add column if not exists podium_message text not null default ''
  check (char_length(podium_message) <= 80 and podium_message !~ '[[:cntrl:]]');

create or replace function public.pulso_set_podium_message(p_message text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
  message_text text := normalize(btrim(coalesce(p_message, '')), NFC);
begin
  if char_length(message_text) > 80 or message_text ~ '[[:cntrl:]]' then
    raise exception 'El mensaje debe tener como máximo 80 caracteres en una sola línea.' using errcode = '22023';
  end if;
  update pulso_private.players set podium_message = message_text
  where user_id = member_id and admitted;
  if not found then
    raise exception 'Tu cuenta no tiene acceso a la liga privada.' using errcode = '42501';
  end if;
  return message_text;
end;
$$;


create or replace function public.pulso_league()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
begin
  return jsonb_build_object(
    'player', (
      select p.display_name from pulso_private.players as p where p.user_id = member_id
    ),
    'podium_message', (select p.podium_message from pulso_private.players as p where p.user_id = member_id),
    'challenges', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', c.id, 'title', c.title, 'author', c.author,
          'source_url', c.source_url, 'level', c.league_level, 'closes_at', c.closes_at, 'target_wpm', c.target_wpm,
          'best_score', (select max(a.score) from pulso_private.current_league_attempts as a
                         where a.user_id = member_id and a.challenge_id = c.id))
        order by c.league_level, c.id
      ), '[]'::jsonb)
      from pulso_private.challenges as c
      where c.league_level is not null and statement_timestamp() >= c.opens_at and statement_timestamp() < c.closes_at
    )
  );
end;
$$;

create or replace function public.pulso_finish_attempt(p_attempt_id uuid, p_keystrokes text)
returns table (duration_ms integer, errors integer, wpm numeric, accuracy numeric,
               score numeric, best_score numeric, points_added numeric)
language plpgsql security definer
set search_path = ''
as $$
declare
  finished timestamptz := clock_timestamp();
  member_id uuid := pulso_private.require_member();
  attempt pulso_private.attempts;
  challenge pulso_private.challenges;
  keystrokes text;
  character text;
  passage_length integer;
  position integer := 1;
  mistakes integer := 0;
  remaining_errors integer := 0;
  written text[] := array[]::text[];
  previous_best numeric;
  elapsed_ms integer;
  typing_speed numeric;
  precision_percent numeric;
  grade numeric;
begin
  -- Serialize finishes for a member so concurrent requests cannot both add the same points.
  perform 1 from pulso_private.players as p
  where p.user_id = member_id and p.admitted for update;
  if not found then
    raise exception 'Tu cuenta no tiene acceso a la liga privada.' using errcode = '42501';
  end if;

  select a.* into attempt from pulso_private.attempts as a
  where a.id = p_attempt_id and a.user_id = member_id for update;
  if not found then
    raise exception 'Intento no disponible.' using errcode = '22023';
  end if;

  select max(a.score) into previous_best from pulso_private.current_league_attempts as a
  where a.user_id = member_id and a.challenge_id = attempt.challenge_id;

  if attempt.finished_at is not null then
    return query select attempt.duration_ms, attempt.errors, attempt.wpm, attempt.accuracy,
      attempt.score, previous_best, 0::numeric;
    return;
  end if;

  select c.* into strict challenge from pulso_private.challenges as c
  where c.id = attempt.challenge_id;
  if finished >= least(attempt.started_at + interval '20 minutes', challenge.closes_at)
     or challenge.closes_at is null
     or finished < attempt.started_at + interval '1 second' then
    raise exception 'El tiempo del intento no es válido.' using errcode = '22023';
  end if;

  if p_keystrokes is null or octet_length(p_keystrokes) > 16384 then
    raise exception 'Entrada de mecanografía no válida.' using errcode = '22023';
  end if;
  keystrokes := normalize(p_keystrokes, NFC);
  passage_length := char_length(challenge.passage);
  if challenge.league_level is null then
    foreach character in array string_to_array(keystrokes, null) loop
      if position > passage_length then
        raise exception 'Hay pulsaciones después del final del texto.' using errcode = '22023';
      end if;
      if character = substr(challenge.passage, position, 1) then
        position := position + 1;
      else
        mistakes := mistakes + 1;
      end if;
    end loop;
    if position <= passage_length then
      raise exception 'El texto está incompleto.' using errcode = '22023';
    end if;
  else
    foreach character in array string_to_array(keystrokes, null) loop
      if character = chr(8) then
        if position > 1 then
          position := position - 1;
        end if;
      else
        if position > passage_length or character ~ '[[:cntrl:]]' then
          raise exception 'Entrada de mecanografía no válida.' using errcode = '22023';
        end if;
        written[position] := character;
        if character <> substr(challenge.passage, position, 1) then
          mistakes := mistakes + 1;
        end if;
        position := position + 1;
      end if;
    end loop;
    if position <= passage_length then
      raise exception 'El texto está incompleto.' using errcode = '22023';
    end if;
    for i in 1..passage_length loop
      if written[i] <> substr(challenge.passage, i, 1) then
        remaining_errors := remaining_errors + 1;
      end if;
    end loop;
  end if;

  elapsed_ms := round(extract(epoch from finished - attempt.started_at) * 1000);
  if challenge.league_level is null then
    typing_speed := passage_length * 12000.0 / elapsed_ms;
    precision_percent := 100.0 * passage_length / (passage_length + mistakes);
    grade := round(65 * least(typing_speed / challenge.target_wpm, 1) + 0.35 * precision_percent, 2);
  else
    typing_speed := (passage_length - remaining_errors) * 12000.0 / elapsed_ms;
    precision_percent := 100.0 * (passage_length - remaining_errors) / passage_length;
    grade := round(greatest(0,
      50 * least(typing_speed / challenge.target_wpm, 1) + 0.50 * precision_percent
      - 4 * remaining_errors - 1.25 * (mistakes - remaining_errors)
    ), 2);
  end if;

  update pulso_private.attempts as a set
    finished_at = finished, duration_ms = elapsed_ms, errors = mistakes,
    wpm = round(typing_speed, 2), accuracy = round(precision_percent, 2), score = grade
  where a.id = attempt.id
  returning a.* into attempt;

  return query select attempt.duration_ms, attempt.errors, attempt.wpm, attempt.accuracy,
    attempt.score,
    case when exists (select 1 from pulso_private.current_league_attempts x where x.id = attempt.id)
         then greatest(grade, previous_best) else previous_best end,
    case when exists (select 1 from pulso_private.current_league_attempts x where x.id = attempt.id)
         then greatest(grade - coalesce(previous_best, 0), 0) else 0 end;
end;
$$;

create or replace function public.pulso_launch_race(p_challenge_id uuid, p_launch_id uuid)
returns table (attempt_id uuid, passage text, started_at timestamptz, deadline timestamptz, ghosts jsonb)
language plpgsql security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
  challenge pulso_private.challenges;
  attempt pulso_private.attempts;
  started timestamptz;
begin
  perform 1 from pulso_private.players as p
  where p.user_id = member_id and p.admitted for update;
  if not found then
    raise exception 'Tu cuenta no tiene acceso a la liga privada.' using errcode = '42501';
  end if;

  started := clock_timestamp();
  select c.* into challenge from pulso_private.challenges as c
  where c.id = p_challenge_id and started >= c.opens_at and started < c.closes_at;
  if not found then
    raise exception 'El reto no está abierto.' using errcode = '22023';
  end if;

  if p_launch_id is null then
    raise exception 'La salida no es válida.' using errcode = '22023';
  end if;

  select a.* into attempt from pulso_private.attempts as a
  where a.id = p_launch_id and a.user_id = member_id and a.challenge_id = challenge.id;
  if not found then
    insert into pulso_private.attempts as a (id, user_id, challenge_id, started_at)
    values (p_launch_id, member_id, challenge.id, started)
    on conflict (user_id, challenge_id) where finished_at is null
    do update set id = excluded.id, started_at = excluded.started_at
    returning a.* into attempt;
  end if;

  return query select attempt.id, challenge.passage, attempt.started_at,
    least(attempt.started_at + interval '20 minutes', challenge.closes_at),
    (
      select coalesce(jsonb_agg(
        jsonb_build_object('display_name', ranked.display_name, 'duration_ms', ranked.duration_ms)
        order by ranked.score desc, ranked.duration_ms, ranked.user_id
      ), '[]'::jsonb)
      from (
        select best.*
        from (
          select distinct on (a.user_id) a.user_id, p.display_name, a.duration_ms, a.score
          from pulso_private.current_league_attempts as a
          join pulso_private.players as p on p.user_id = a.user_id
          where a.challenge_id = challenge.id and a.finished_at is not null
            and a.user_id <> member_id and p.admitted
          order by a.user_id, a.score desc, a.duration_ms, a.id
        ) as best
        order by best.score desc, best.duration_ms, best.user_id
        limit 2
      ) as ranked
    );
end;
$$;

create or replace function public.pulso_leaderboard()
returns table (place bigint, display_name text, points numeric, challenges_played bigint, is_you boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
begin
  return query
  with best as (
    select a.user_id, a.challenge_id, max(a.score) as score
    from pulso_private.current_league_attempts as a
    join pulso_private.challenges as c on c.id = a.challenge_id
    where a.finished_at is not null and c.league_level is not null
    group by a.user_id, a.challenge_id
  ), totals as (
    select b.user_id, sum(b.score) as points, count(*) as challenges_played
    from best as b group by b.user_id
  )
  select rank() over (order by coalesce(t.points, 0) desc), p.display_name,
    coalesce(t.points, 0), coalesce(t.challenges_played, 0),
    p.user_id = member_id
  from pulso_private.players as p left join totals as t using (user_id)
  where p.admitted
  order by coalesce(t.points, 0) desc, p.display_name, p.user_id;
end;
$$;

create or replace function public.pulso_podium()
returns table (place bigint, display_name text, points numeric, challenges_played bigint, is_you boolean, message text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
begin
  return query
  with best as (
    select a.user_id, a.challenge_id, max(a.score) as score
    from pulso_private.current_league_attempts as a
    join pulso_private.challenges as c on c.id = a.challenge_id
    where a.finished_at is not null and c.league_level is not null
    group by a.user_id, a.challenge_id
  ), totals as (
    select b.user_id, sum(b.score) as points, count(*) as challenges_played
    from best as b group by b.user_id
  )
  select rank() over (order by coalesce(t.points, 0) desc), p.display_name,
    coalesce(t.points, 0), coalesce(t.challenges_played, 0),
    p.user_id = member_id, p.podium_message
  from pulso_private.players as p left join totals as t using (user_id)
  where p.admitted
  order by coalesce(t.points, 0) desc, p.display_name, p.user_id;
end;
$$;

revoke execute on function public.pulso_podium(), public.pulso_set_podium_message(text)
  from public, anon, authenticated;
grant execute on function public.pulso_podium(), public.pulso_set_podium_message(text)
  to authenticated;

notify pgrst, 'reload schema';

commit;

select starts_at as nueva_clasificacion_desde
from pulso_private.league_resets where event = 'revanchas';
