-- 338 AI 분당 한도 예약을 DB 에 둔다
--
-- 왜: 예약이 서버 인스턴스 메모리에만 있으면 운영(Vercel, 인스턴스 여럿)에서
-- 인스턴스를 넘는 동시 호출을 못 막는다. 원장(ai_llm_calls)은 끝난 호출만 세므로
-- 같은 순간에 다른 인스턴스로 들어온 호출끼리는 서로를 못 본다.
-- 그래서 확인과 예약을 한 트랜잭션에서 창구별 advisory lock 아래 한다.
--
-- 세는 조건은 apps/web/lib/ai/budget-gate.ts 의 NOT_DENIED 와 같다
-- (거절 줄은 사용량이 아니다, 오류가 NULL 인 성공 줄은 센다)

create table if not exists public.ai_budget_reservations (
  id uuid primary key default gen_random_uuid(),
  surface text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists ai_budget_reservations_surface_expires_idx
  on public.ai_budget_reservations (surface, expires_at);

-- S1 같은 판에서 잠금, 정책 없음 = 서비스롤만
alter table public.ai_budget_reservations enable row level security;
revoke all on table public.ai_budget_reservations from public, anon, authenticated;

create or replace function public.ai_budget_reserve(
  p_surface text,
  p_daily_limit int,
  p_per_minute_limit int,
  p_ttl_seconds int
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_day_start timestamptz := date_trunc('day', v_now at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  v_window_start timestamptz := v_now - interval '60 seconds';
  v_ttl int := least(greatest(coalesce(p_ttl_seconds, 180), 1), 3600);
  v_ledger_today int;
  v_ledger_minute int;
  v_ledger_oldest timestamptz;
  v_reserved int;
  v_reserved_oldest timestamptz;
  v_used_today int;
  v_used_minute int;
  v_oldest timestamptz;
  v_allowed boolean;
  v_id uuid := null;
begin
  if p_surface is null or length(trim(p_surface)) = 0 then
    raise exception 'ai_budget_reserve: surface 가 비었다';
  end if;
  if p_daily_limit is null or p_daily_limit < 0
     or p_per_minute_limit is null or p_per_minute_limit < 0 then
    raise exception 'ai_budget_reserve: 한도가 올바르지 않다';
  end if;

  -- 같은 창구의 확인과 예약을 한 줄로 세운다. 트랜잭션이 끝나면 풀린다
  perform pg_advisory_xact_lock(hashtext('ai_budget:' || p_surface));

  -- 끝을 못 알리고 사라진 호출의 예약은 여기서 치운다
  delete from public.ai_budget_reservations
   where surface = p_surface and expires_at <= v_now;

  select count(*)::int into v_ledger_today
    from public.ai_llm_calls
   where surface = p_surface
     and (error is null or error not like 'ai_budget_denied%')
     and created_at >= v_day_start;

  select count(*)::int, min(created_at) into v_ledger_minute, v_ledger_oldest
    from public.ai_llm_calls
   where surface = p_surface
     and (error is null or error not like 'ai_budget_denied%')
     and created_at >= v_window_start;

  select count(*)::int, min(created_at) into v_reserved, v_reserved_oldest
    from public.ai_budget_reservations
   where surface = p_surface and expires_at > v_now;

  -- 아직 안 적힌 예약은 하루와 분당 양쪽에 센다
  v_used_today := v_ledger_today + v_reserved;
  v_used_minute := v_ledger_minute + v_reserved;
  v_oldest := case
    when v_ledger_oldest is null then v_reserved_oldest
    when v_reserved_oldest is null then v_ledger_oldest
    else least(v_ledger_oldest, v_reserved_oldest)
  end;
  v_allowed := v_used_today < p_daily_limit and v_used_minute < p_per_minute_limit;

  if v_allowed then
    insert into public.ai_budget_reservations (surface, expires_at)
    values (p_surface, v_now + make_interval(secs => v_ttl))
    returning id into v_id;
  end if;

  return jsonb_build_object(
    'allowed', v_allowed,
    'reservation_id', v_id,
    'used_today', v_used_today,
    'used_minute', v_used_minute,
    'oldest_in_window', v_oldest
  );
end;
$$;

create or replace function public.ai_budget_release(p_id uuid)
returns void
language sql
security invoker
set search_path = public, pg_temp
as $$
  delete from public.ai_budget_reservations where id = p_id;
$$;

revoke execute on function public.ai_budget_reserve(text, int, int, int) from public, anon, authenticated;
revoke execute on function public.ai_budget_release(uuid) from public, anon, authenticated;
grant execute on function public.ai_budget_reserve(text, int, int, int) to service_role;
grant execute on function public.ai_budget_release(uuid) to service_role;
grant select, insert, delete on table public.ai_budget_reservations to service_role;
