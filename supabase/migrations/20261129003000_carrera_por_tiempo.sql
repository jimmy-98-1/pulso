begin;

-- Keep historical results. The existing current-season view reads the latest cutoff.
insert into pulso_private.league_resets (event, starts_at)
values ('carrera-tiempo', clock_timestamp())
on conflict (event) do nothing;

create or replace function public.pulso_league()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
begin
  return jsonb_build_object(
    'strict_race', true,
    'player', (
      select p.display_name from pulso_private.players as p where p.user_id = member_id
    ),
    'podium_message', (select p.podium_message from pulso_private.players as p where p.user_id = member_id),
    'challenges', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', c.id, 'title', c.title, 'author', c.author,
          'source_url', c.source_url, 'level', c.league_level, 'closes_at', c.closes_at, 'target_wpm', c.target_wpm,
          'record', records.best,
          'best_score', (select max(a.score) from pulso_private.current_league_attempts as a
                         where a.user_id = member_id and a.challenge_id = c.id))
        order by c.league_level, c.id
      ), '[]'::jsonb)
      from pulso_private.challenges as c
      left join lateral (
        select jsonb_build_object(
          'score', max(leader.score),
          'pilots', jsonb_agg(jsonb_build_object('name', leader.display_name,
                                                'is_you', leader.user_id = member_id)
                              order by leader.display_name, leader.user_id)
        ) as best
        from (
          select p.user_id, p.display_name, max(a.score) as score
          from pulso_private.current_league_attempts as a
          join pulso_private.players as p on p.user_id = a.user_id
          where a.challenge_id = c.id and a.finished_at is not null and p.admitted
          group by p.user_id, p.display_name
          order by max(a.score) desc
          fetch first 1 row with ties
        ) as leader
        having count(*) > 0
      ) as records on true
      where c.league_level is not null and c.league_edition = 2 and statement_timestamp() >= c.opens_at and statement_timestamp() < c.closes_at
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
  strict_race boolean;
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
  select challenge.league_edition = 2 and attempt.started_at >= r.starts_at
  into strict_race from pulso_private.league_resets as r
  where r.event = 'carrera-tiempo';
  keystrokes := normalize(p_keystrokes, NFC);
  passage_length := char_length(challenge.passage);
  if strict_race or challenge.league_level is null then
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
  if strict_race then
    typing_speed := passage_length * 12000.0 / elapsed_ms;
    precision_percent := 100.0 * passage_length / (passage_length + mistakes);
    grade := round(100 * typing_speed / (typing_speed + challenge.target_wpm * 3.0 / 7), 2);
  elsif challenge.league_level is null then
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

notify pgrst, 'reload schema';

commit;

select starts_at as clasificacion_reiniciada_desde
from pulso_private.league_resets where event = 'carrera-tiempo';
