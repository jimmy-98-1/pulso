begin;

create or replace function public.pulso_race_benchmarks(p_challenge_id uuid)
returns table (is_you boolean, display_name text, duration_ms integer)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id uuid := pulso_private.require_member();
begin
  return query
  select p.user_id = member_id, p.display_name, min(a.duration_ms)
  from pulso_private.current_league_attempts as a
  join pulso_private.players as p on p.user_id = a.user_id
  join pulso_private.challenges as c on c.id = a.challenge_id
  where c.id = p_challenge_id and c.league_level is not null and c.league_edition = 2
    and statement_timestamp() >= c.opens_at and statement_timestamp() < c.closes_at
    and p.admitted and a.finished_at is not null and a.duration_ms > 0
  group by p.user_id, p.display_name
  order by min(a.duration_ms), p.display_name, p.user_id;
end;
$$;

revoke all on function public.pulso_race_benchmarks(uuid) from public, anon;
grant execute on function public.pulso_race_benchmarks(uuid) to authenticated;
notify pgrst, 'reload schema';

commit;
