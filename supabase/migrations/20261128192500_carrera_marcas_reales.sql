begin;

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
          from pulso_private.attempts as a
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

revoke execute on function public.pulso_launch_race(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pulso_launch_race(uuid, uuid) to authenticated;

-- El texto anterior conserva sus intentos. Las marcas del nuevo reto se guardan aparte.
with beginner as (
  insert into pulso_private.challenges
    (slug, title, author, source_url, passage, target_wpm, opens_at, closes_at)
  values (
    'una-luz-cerca-de-la-luna', 'Una luz cerca de la luna', 'PULSO',
    'https://jimmy-98-1.github.io/pulso/',
    'la nave sale de la base y cruza el cielo oscuro al pasar cerca de la luna los tres pilotos ven una luz suave que gira despacio juntos siguen la luz hasta encontrar un lugar seguro para volver a casa',
    25, now(), now() + interval '7 days'
  )
  on conflict (slug) do nothing
  returning id
)
update pulso_private.challenges as c
set closes_at = least(c.closes_at, greatest(
  now(),
  c.opens_at + interval '1 millisecond',
  coalesce((
    select max(a.started_at + interval '20 minutes')
    from pulso_private.attempts as a
    where a.challenge_id = c.id and a.finished_at is null
  ), now())
))
where exists (select 1 from beginner)
  and c.slug in ('zapaticos-piloto', 'zapaticos-piloto-ampliado', 'quijote-capitulo-1')
  and c.opens_at <= now()
  and c.closes_at > now();

notify pgrst, 'reload schema';

commit;

select title as reto, target_wpm as objetivo_ppm
from pulso_private.challenges
where slug = 'una-luz-cerca-de-la-luna';
