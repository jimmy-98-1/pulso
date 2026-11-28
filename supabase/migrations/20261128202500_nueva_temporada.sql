begin;

-- The old league attempts remain available for historical review in the database.
alter table pulso_private.challenges
  add column if not exists league_level integer check (league_level between 1 and 10);
create unique index if not exists pulso_league_level_unique
  on pulso_private.challenges (league_level) where league_level is not null;

alter table pulso_private.attempts drop constraint if exists attempts_wpm_check;
alter table pulso_private.attempts add constraint attempts_wpm_check check (wpm >= 0);

insert into pulso_private.challenges
  (slug, title, author, source_url, target_wpm, passage, league_level, opens_at, closes_at)
select 'temporada-2-' || level, title, 'PULSO', 'https://jimmy-98-1.github.io/pulso/',
  target_wpm, passage, level, now(), 'infinity'::timestamptz
from (values
  (1, 'Una luz cerca de la luna', 40, 'la nave sale de la base y cruza el cielo oscuro al pasar cerca de la luna los tres pilotos ven una luz suave que gira despacio juntos siguen la luz hasta encontrar un lugar seguro para volver a casa'),
  (2, 'Luces en la costa', 43, 'al caer la noche el viento mueve las hojas junto al mar el barco pasa cerca del faro y todos miran la luz que va de un lado a otro mientras las olas llegan a la arena'),
  (3, 'La estación azul', 46, 'La estación azul se ve desde lejos. Martín mira por la ventana, señala el camino y llama a su equipo. La nave gira con calma y, después de una breve espera, todos oyen el sonido de la puerta al abrirse.'),
  (4, 'Mapa de estrellas', 49, 'Clara dibujó un mapa con lápiz y señaló tres estrellas cerca de la Luna. ¿Cuál brillaba más? Su hermano miró por el telescopio, buscó la más pequeña y anotó la hora exacta antes de que una nube cubriera el cielo.'),
  (5, 'El hangar número siete', 52, 'A las 07:45 se abrió el hangar 7. El equipo comprobó los motores, revisó 12 cajas y anotó el peso de la carga: 85 kilos. ¿Estaba todo listo? La comandante pidió una última revisión antes de autorizar la salida.'),
  (6, 'Lluvia de meteoros', 55, 'Durante la madrugada, una ráfaga de meteoros cruzó el cielo. El radar detectó 24 señales en menos de 3 minutos; sin embargo, ninguna pasó cerca de la nave. ¡Qué alivio! La tripulación volvió a su puesto y siguió observando.'),
  (7, 'Enlace con Neptuno', 58, 'La señal llegó a las 16:38, con un 87% de intensidad. Adrián ajustó la antena (canal 4), verificó la presión y escribió: "Recibido por Neptuno". Después, el técnico reconectó dos módulos y comparó las cifras con la hoja de control.'),
  (8, 'Bitácora de emergencia', 61, 'Bitácora 09-B: el sensor térmico registró 38,7 grados, pero el módulo secundario marcó 36,2. ¿Había un fallo de calibración? Nuria revisó el gráfico, corrigió el desfase y envió un aviso urgente: "Repitan la medición; luego, confirmen el resultado".'),
  (9, 'Maniobra de acoplamiento', 64, 'Ajuste orbital [fase 3]: reduce el empuje al 12%, gira 45 grados y activa el propulsor lateral. ¡No excedas el límite! Si el indicador parpadea, cambia de canal (VHF-8) y comprueba que ambos módulos mantengan la misma orientación.'),
  (10, 'El código del horizonte', 68, 'Protocolo [Z-19]: rumbo 273,4 grados; altitud 8.350 m; batería 62%. ¿Confirmas el enlace? Envía "Órbita estable" a control@pulso.es y verifica el bloque {nave:7, código:Ñ4}. ¡Atención! Si cambia la presión, repite la secuencia y anota la hora exacta.')
) as texts(level,title,target_wpm,passage)
on conflict (slug) do nothing;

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
    'challenges', (
      select coalesce(jsonb_agg(
        jsonb_build_object('id', c.id, 'title', c.title, 'author', c.author,
          'source_url', c.source_url, 'level', c.league_level, 'closes_at', c.closes_at, 'target_wpm', c.target_wpm,
          'best_score', (select max(a.score) from pulso_private.attempts as a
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
      55 * least(typing_speed / challenge.target_wpm, 1) + 0.45 * precision_percent
      - 2 * remaining_errors - 0.35 * (mistakes - remaining_errors)
    ), 2);
  end if;

  update pulso_private.attempts as a set
    finished_at = finished, duration_ms = elapsed_ms, errors = mistakes,
    wpm = round(typing_speed, 2), accuracy = round(precision_percent, 2), score = grade
  where a.id = attempt.id
  returning a.* into attempt;

  return query select attempt.duration_ms, attempt.errors, attempt.wpm, attempt.accuracy,
    attempt.score, greatest(grade, previous_best), greatest(grade - coalesce(previous_best, 0), 0);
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
    from pulso_private.attempts as a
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

notify pgrst, 'reload schema';

commit;

select league_level as nivel, title as reto, target_wpm as objetivo_ppm
from pulso_private.challenges where league_level is not null
order by league_level;
