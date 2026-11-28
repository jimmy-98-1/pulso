begin;

create schema pulso_private;
revoke all on schema pulso_private from public, anon, authenticated;

create table pulso_private.players (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 32),
  admitted boolean not null default true
);

create table pulso_private.challenges (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  author text not null,
  source_url text not null,
  passage text not null check (
    char_length(passage) between 100 and 700
    and passage = normalize(btrim(passage), NFC)
    and passage !~ '[[:cntrl:]]'
  ),
  target_wpm integer not null check (target_wpm between 10 and 150),
  opens_at timestamptz,
  closes_at timestamptz,
  check (
    (opens_at is null and closes_at is null)
    or (opens_at is not null and closes_at is not null and closes_at > opens_at)
  )
);

create table pulso_private.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references pulso_private.players(user_id) on delete cascade,
  challenge_id uuid not null references pulso_private.challenges(id),
  started_at timestamptz not null,
  finished_at timestamptz,
  duration_ms integer check (duration_ms > 0),
  errors integer check (errors >= 0),
  wpm numeric(8,2) check (wpm > 0),
  accuracy numeric(5,2) check (accuracy between 0 and 100),
  score numeric(5,2) check (score between 0 and 100),
  check (
    (finished_at is null and num_nonnulls(duration_ms, errors, wpm, accuracy, score) = 0)
    or (finished_at >= started_at and finished_at is not null
        and num_nonnulls(duration_ms, errors, wpm, accuracy, score) = 5)
  )
);

create unique index pulso_active_attempt
  on pulso_private.attempts (user_id, challenge_id) where finished_at is null;

create index pulso_finished_attempts
  on pulso_private.attempts (user_id, challenge_id, score desc) where finished_at is not null;

alter table pulso_private.players enable row level security;
alter table pulso_private.challenges enable row level security;
alter table pulso_private.attempts enable row level security;
revoke all on all tables in schema pulso_private from public, anon, authenticated;

create function pulso_private.require_member()
returns uuid
language plpgsql stable
set search_path = ''
as $$
declare
  member_id uuid := auth.uid();
begin
  if not exists (
    select 1 from pulso_private.players as p where p.user_id = member_id and p.admitted
  ) then
    raise exception 'Tu cuenta no tiene acceso a la liga privada.' using errcode = '42501';
  end if;
  return member_id;
end;
$$;

create function public.pulso_league()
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
    'challenges', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', c.id, 'title', c.title, 'author', c.author,
          'source_url', c.source_url, 'closes_at', c.closes_at, 'target_wpm', c.target_wpm,
          'best_score', (select max(a.score) from pulso_private.attempts as a
                         where a.user_id = member_id and a.challenge_id = c.id))
        order by c.opens_at desc, c.id
      ), '[]'::jsonb)
      from pulso_private.challenges as c
      where statement_timestamp() >= c.opens_at and statement_timestamp() < c.closes_at
    )
  );
end;
$$;

create function public.pulso_start_attempt(p_challenge_id uuid)
returns table (attempt_id uuid, passage text, started_at timestamptz, deadline timestamptz)
language plpgsql security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
  challenge pulso_private.challenges;
  attempt pulso_private.attempts;
  started timestamptz := clock_timestamp();
begin
  select c.* into challenge from pulso_private.challenges as c
  where c.id = p_challenge_id and started >= c.opens_at and started < c.closes_at;
  if not found then
    raise exception 'El reto no está abierto.' using errcode = '22023';
  end if;

  insert into pulso_private.attempts as a (user_id, challenge_id, started_at)
  values (member_id, challenge.id, started)
  on conflict (user_id, challenge_id) where finished_at is null
  do update set
    id = case when a.started_at + interval '20 minutes' <= started then excluded.id else a.id end,
    started_at = case when a.started_at + interval '20 minutes' <= started then started else a.started_at end
  returning a.* into attempt;

  return query select attempt.id, challenge.passage, attempt.started_at,
    least(attempt.started_at + interval '20 minutes', challenge.closes_at);
end;
$$;

-- Compare each received character with the next expected character, like PULSO.
-- The submission does not supply its own score, elapsed time or error total.
create function public.pulso_finish_attempt(p_attempt_id uuid, p_keystrokes text)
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

  select max(a.score) into previous_best from pulso_private.attempts as a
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

  elapsed_ms := round(extract(epoch from finished - attempt.started_at) * 1000);
  typing_speed := passage_length * 12000.0 / elapsed_ms;
  precision_percent := 100.0 * passage_length / (passage_length + mistakes);
  grade := round(65 * least(typing_speed / challenge.target_wpm, 1) + 0.35 * precision_percent, 2);

  update pulso_private.attempts as a set
    finished_at = finished, duration_ms = elapsed_ms, errors = mistakes,
    wpm = round(typing_speed, 2), accuracy = round(precision_percent, 2), score = grade
  where a.id = attempt.id
  returning a.* into attempt;

  return query select attempt.duration_ms, attempt.errors, attempt.wpm, attempt.accuracy,
    attempt.score, greatest(grade, previous_best), greatest(grade - coalesce(previous_best, 0), 0);
end;
$$;

create function public.pulso_leaderboard()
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
    from pulso_private.attempts as a
    where a.finished_at is not null
    group by a.user_id, a.challenge_id
  ), totals as (
    select b.user_id, sum(b.score) as points, count(*) as challenges_played
    from best as b group by b.user_id
  )
  select rank() over (order by t.points desc), p.display_name, t.points, t.challenges_played,
    p.user_id = member_id
  from totals as t join pulso_private.players as p using (user_id)
  where p.admitted
  order by t.points desc, p.display_name, p.user_id;
end;
$$;

revoke execute on function pulso_private.require_member() from public, anon, authenticated;
revoke execute on function public.pulso_league(), public.pulso_start_attempt(uuid),
  public.pulso_finish_attempt(uuid, text), public.pulso_leaderboard() from public, anon, authenticated;
grant execute on function public.pulso_league(), public.pulso_start_attempt(uuid),
  public.pulso_finish_attempt(uuid, text), public.pulso_leaderboard() to authenticated;

insert into pulso_private.challenges (slug, title, author, source_url, passage, target_wpm)
values (
  'quijote-capitulo-1', 'Don Quijote de la Mancha · Capítulo I', 'Miguel de Cervantes',
  'https://cvc.cervantes.es/literatura/clasicos/quijote/edicion/parte1/cap01/default.htm',
  'En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo de los de lanza en astillero, adarga antigua, rocín flaco y galgo corredor.',
  60
);

commit;
