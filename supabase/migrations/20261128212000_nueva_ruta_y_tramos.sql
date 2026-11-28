begin;

alter table pulso_private.challenges add column if not exists league_edition integer not null default 1;
create unique index if not exists pulso_league_edition_level_unique
  on pulso_private.challenges (league_edition, league_level) where league_level is not null;
drop index if exists pulso_private.pulso_league_level_unique;

alter table pulso_private.attempts add column if not exists race_splits_ms integer[];

insert into pulso_private.league_resets values ('nueva-ruta-por-tramos', clock_timestamp())
  on conflict (event) do nothing;

insert into pulso_private.challenges
  (slug, title, author, source_url, target_wpm, passage, league_level, league_edition, opens_at, closes_at)
select 'ruta-tramos-' || level, title, 'PULSO', 'https://jimmy-98-1.github.io/pulso/',
  target_wpm, passage, level, 2, now(), 'infinity'::timestamptz
from (values
  (1, 'Una luz cerca de la luna', 35, 'la nave sale de la base y cruza el cielo oscuro al pasar cerca de la luna los tres pilotos ven una luz suave que gira despacio juntos siguen la luz hasta encontrar un lugar seguro para volver a casa'),
  (2, 'Una tarde en el puerto', 37, 'la tarde cae sobre el puerto y el agua refleja las luces del paseo una barca se mueve despacio junto al muro mientras la gente vuelve a casa y el viento lleva el olor del mar hasta la plaza'),
  (3, 'Camino al mirador', 39, 'el sendero sube entre los pinos y cruza un puente de madera desde el mirador vemos los barcos que regresan al puerto y las primeras luces del pueblo al otro lado del valle la sombra de la tarde se alarga sobre los campos'),
  (4, 'La ruta de la colina', 41, 'el equipo recorre el sendero de la colina y observa el movimiento de las nubes sobre el bosque cuando el viento cambia de rumbo los viajeros buscan un refugio bajo las ramas y esperan con calma hasta que vuelve la luz del sol'),
  (5, 'La ventana del tren', 43, 'Eva sube al tren, guarda la mochila y mira por la ventana. Bruno se sienta al lado, abre su cuaderno y dibuja el puente. Cuando el tren llega al pueblo, los dos bajan con calma y caminan hasta la plaza.'),
  (6, 'El faro de la costa', 45, 'Marta abre la puerta del faro, enciende la luz y saluda a Mario. Desde arriba ven las barcas, las olas y la arena. El viento mueve las nubes, pero la luz del faro sigue marcando el camino hacia el puerto.'),
  (7, 'Cuaderno de ruta', 47, 'Inés prepara el cuaderno, Lucía revisa el mapa y Héctor guarda la brújula. Cuando empieza el paseo, el grupo sigue el río hasta el puente. Allí hacen una pausa, escuchan el agua y apuntan el nombre del lugar antes de continuar.'),
  (8, 'La estación de la montaña', 49, 'Óscar cruza la estación, busca el andén y comprueba el número de su vagón. La montaña queda atrás, las vías se acercan al río y la niebla se abre poco a poco. Al llegar al valle, Inés recoge su maleta y Martín guarda los billetes.'),
  (9, 'Señal de salida', 51, '¿Está lista la nave? La base abre a las 08:30 y el equipo tiene 12 minutos para revisar el motor. Clara anota la señal, ajusta la radio (canal 3) y avisa: "Todo listo". ¡Buen viaje!'),
  (10, 'Regreso a la base', 54, 'Registro [B-12]: la batería marca 76% y el radar confirma la ruta. ¿Podemos volver? Alba reduce la velocidad, guarda el informe en el sector 4 y envía el aviso a base@pulso.es. ¡La pista está libre!')
) as texts(level,title,target_wpm,passage)
on conflict (slug) do nothing;

create or replace view pulso_private.current_league_attempts as
select a.*
from pulso_private.attempts as a
join pulso_private.challenges as c on c.id = a.challenge_id
where a.started_at >= (select max(r.starts_at) from pulso_private.league_resets as r)
  and c.league_edition = 2;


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
        jsonb_build_object('display_name', ranked.display_name, 'duration_ms', ranked.duration_ms, 'splits_ms', ranked.race_splits_ms)
        order by ranked.score desc, ranked.duration_ms, ranked.user_id
      ), '[]'::jsonb)
      from (
        select best.*
        from (
          select distinct on (a.user_id) a.user_id, p.display_name, a.duration_ms, a.score, a.race_splits_ms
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

create or replace function public.pulso_finish_race(
  p_attempt_id uuid, p_keystrokes text, p_splits_ms integer[]
)
returns table (duration_ms integer, errors integer, wpm numeric, accuracy numeric,
               score numeric, best_score numeric, points_added numeric)
language plpgsql security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
  saved record;
begin
  select * into strict saved from public.pulso_finish_attempt(p_attempt_id, p_keystrokes);
  if array_ndims(p_splits_ms) = 1 and array_lower(p_splits_ms, 1) = 1
     and cardinality(p_splits_ms) = 3
     and 0 <= p_splits_ms[1] and p_splits_ms[1] <= p_splits_ms[2]
     and p_splits_ms[2] <= p_splits_ms[3] and p_splits_ms[3] <= saved.duration_ms then
    update pulso_private.attempts set race_splits_ms = p_splits_ms
    where id = p_attempt_id and user_id = member_id and race_splits_ms is null;
  end if;
  return query select saved.duration_ms, saved.errors, saved.wpm, saved.accuracy,
    saved.score, saved.best_score, saved.points_added;
end;
$$;

revoke execute on function public.pulso_finish_race(uuid, text, integer[]) from public, anon, authenticated;
grant execute on function public.pulso_finish_race(uuid, text, integer[]) to authenticated;

notify pgrst, 'reload schema';

commit;

select league_level as nivel, title as reto from pulso_private.challenges
where league_edition = 2 order by league_level;
