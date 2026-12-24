-- 340 예약 함수의 만료 청소가 다른 창구와 서로 기다리지 않게 한다
--
-- 왜 (2차 보안 리뷰 MEDIUM 1, LOW 4)
-- 339 는 창구 잠금을 잡은 뒤 모든 창구의 지난 예약을 지웠다. 다른 창구가 같은 줄을 지우는 중이면
-- 서로의 줄 잠금을 기다리고, 창구 잠금과 엮이면 교착할 수 있다. 남이 잡은 줄은 건너뛰고(skip locked) 치운다.
-- 잠금 대기 실패(55P03, 40P01)는 앱이 한 번 다시 묻고, 그래도 안 되면 분당 한도 거절로 판정한다
-- (메모리 셈으로 떨어지면 몰릴 때 한도가 풀린다). 그 판단은 apps/web/lib/ai/budget-gate.ts 에 있다.
-- 339 가 원장에 칸을 더했으므로 PostgREST 가 새 칸을 알도록 스키마를 다시 읽힌다.

create or replace function public.ai_budget_reserve(
  p_surface text,
  p_keys text[],
  p_ttl_seconds int
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
set lock_timeout = '1s'
as $$
declare
  v_now timestamptz := now();
  v_day_start timestamptz := date_trunc('day', v_now at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
  v_window_start timestamptz := v_now - interval '60 seconds';
  v_ttl int := least(greatest(coalesce(p_ttl_seconds, 360), 1), 3600);
  v_limit record;
  v_limit_json jsonb;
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
  -- 창구 이름이 없으면 셀 수 없다. 막지 않는다
  if p_surface is null or length(trim(p_surface)) = 0 then
    return jsonb_build_object('allowed', true, 'reservation_id', null, 'limit', null,
      'used_today', 0, 'used_minute', 0, 'oldest_in_window', null);
  end if;

  -- 같은 창구의 확인과 예약을 한 줄로 세운다. 트랜잭션이 끝나면 풀린다
  perform pg_advisory_xact_lock(hashtext('ai_budget:' || p_surface));

  -- 끝을 못 알리고 사라진 호출의 예약을 치운다. 다른 창구의 줄도 치우되 남이 잡고 있는 줄은 건너뛴다.
  -- 잠금 밖에서 서로의 줄을 기다리면 창구끼리 교착할 수 있다(2차 리뷰 MEDIUM 1). 지난 줄은 어차피 안 센다
  delete from public.ai_budget_reservations
   where id in (
     select id from public.ai_budget_reservations
      where expires_at <= v_now
      order by expires_at
      limit 500
      for update skip locked
   );

  -- 좁은 이름부터 (앱의 budgetKeysFor 순서), 쓸 수 있는 줄만 (앱의 toBudgetLimit 과 같은 조건)
  select b.feature, b.daily_limit, b.per_minute_limit, b.enabled
    into v_limit
    from public.ai_call_budget b
   where b.feature = any(coalesce(p_keys, array[p_surface]))
     and b.daily_limit is not null and b.daily_limit >= 0
     and b.per_minute_limit is not null and b.per_minute_limit >= 1
   order by array_position(coalesce(p_keys, array[p_surface]), b.feature)
   limit 1;

  if not found then
    return jsonb_build_object('allowed', true, 'reservation_id', null, 'limit', null,
      'used_today', 0, 'used_minute', 0, 'oldest_in_window', null);
  end if;

  v_limit_json := jsonb_build_object(
    'feature', v_limit.feature, 'daily_limit', v_limit.daily_limit,
    'per_minute_limit', v_limit.per_minute_limit, 'enabled', v_limit.enabled);

  if v_limit.enabled is false then
    return jsonb_build_object('allowed', false, 'reservation_id', null, 'limit', v_limit_json,
      'used_today', 0, 'used_minute', 0, 'oldest_in_window', null);
  end if;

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

  v_used_today := v_ledger_today + v_reserved;
  v_used_minute := v_ledger_minute + v_reserved;
  v_oldest := case
    when v_ledger_oldest is null then v_reserved_oldest
    when v_reserved_oldest is null then v_ledger_oldest
    else least(v_ledger_oldest, v_reserved_oldest)
  end;
  v_allowed := v_used_today < v_limit.daily_limit and v_used_minute < v_limit.per_minute_limit;

  if v_allowed then
    insert into public.ai_budget_reservations (surface, expires_at)
    values (p_surface, v_now + make_interval(secs => v_ttl))
    returning id into v_id;
  end if;

  return jsonb_build_object(
    'allowed', v_allowed,
    'reservation_id', v_id,
    'limit', v_limit_json,
    'used_today', v_used_today,
    'used_minute', v_used_minute,
    'oldest_in_window', v_oldest
  );
end;
$$;

revoke execute on function public.ai_budget_reserve(text, text[], int) from public, anon, authenticated;
grant execute on function public.ai_budget_reserve(text, text[], int) to service_role;

notify pgrst, 'reload schema';
