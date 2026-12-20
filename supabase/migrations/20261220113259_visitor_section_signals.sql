-- Explicit opt-in, coarse section-use signals only. No account, session, location or raw URL.
create table if not exists public.visitor_section_signals (
 day date not null default ((now() at time zone 'Asia/Seoul')::date),
 section text not null check (section in ('home','explore','map','calendar','place','korea','world','programs','data','magazine','community','saved'))
);
alter table public.visitor_section_signals enable row level security;
revoke all on public.visitor_section_signals from public,anon,authenticated;
grant insert(section) on public.visitor_section_signals to anon,authenticated;
grant select on public.visitor_section_signals to authenticated;
drop policy if exists visitor_signal_submit on public.visitor_section_signals;
create policy visitor_signal_submit on public.visitor_section_signals for insert to anon,authenticated
 with check (day = (now() at time zone 'Asia/Seoul')::date);
drop policy if exists visitor_signal_admin_read on public.visitor_section_signals;
create policy visitor_signal_admin_read on public.visitor_section_signals for select to authenticated
 using ((select public.platform_staff_role()) = 'admin');
create index if not exists visitor_section_signals_day on public.visitor_section_signals(day);
create or replace view public.visitor_section_stats with (security_invoker=true) as
 select day,section,count(*)::bigint as count from public.visitor_section_signals group by day,section;
revoke all on public.visitor_section_stats from public,anon,authenticated;
grant select on public.visitor_section_stats to authenticated;
-- 90 days, cleanup at 03:15 KST
select cron.schedule('aol-visitor-section-retention','15 18 * * *',
 $$delete from public.visitor_section_signals where day < ((now() at time zone 'Asia/Seoul')::date - 89)$$);
