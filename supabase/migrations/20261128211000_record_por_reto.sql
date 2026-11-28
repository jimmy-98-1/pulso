begin;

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
      where c.league_level is not null and statement_timestamp() >= c.opens_at and statement_timestamp() < c.closes_at
    )
  );
end;
$$;

notify pgrst, 'reload schema';

commit;
