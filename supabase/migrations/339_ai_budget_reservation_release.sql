-- 339 AI 예산 예약을 원장 줄과 함께 지운다, 한 번 왕복으로 예약한다
--
-- 왜 (338 보안 리뷰 MEDIUM 셋, LOW 둘)
-- 1 앱이 예약을 따로 풀면 서버리스에서 그 해제가 사라질 수 있고, 그 예약이 만료까지 분당 창을 부풀린다.
--   원장 줄에 예약 번호를 싣고, 줄이 들어가는 같은 트랜잭션에서 그 예약을 지운다.
--   가장 오래된 예약 하나를 지우는 방식은 남의 예약을 지울 수 있어 번호로 지운다.
-- 2 예약 함수가 잠금을 오래 기다리지 않게 lock_timeout 을 둔다. 상한 읽기도 함수 안으로 옮겨 왕복을 하나로 줄인다.
-- 3 지난 예약은 창구와 상관없이 다 치운다.
-- 4 상한이 없거나 비어 있으면 예외 대신 통과한다(모르면 막지 않는다).

alter table public.ai_llm_calls add column if not exists budget_reservation_id uuid;

create index if not exists ai_budget_reservations_expires_idx
  on public.ai_budget_reservations (expires_at);

drop function if exists public.ai_budget_reserve(text, int, int, int);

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

  -- 끝을 못 알리고 사라진 호출의 예약은 창구와 상관없이 치운다
  delete from public.ai_budget_reservations where expires_at <= v_now;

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

-- 원장 줄이 들어가면 그 줄이 쥐었던 예약을 같은 트랜잭션에서 지운다.
-- 호출자 권한으로 돈다: 원장은 서비스롤(관리자 클라이언트)이 적고, 서비스롤은 예약 표를 지울 수 있다.
-- 지우기가 어떤 까닭으로 실패해도 원장 줄은 막지 않는다(기록이 사용자의 일을 멈추지 않는다)
create or replace function public.ai_budget_release_on_ledger()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  begin
    delete from public.ai_budget_reservations where id = new.budget_reservation_id;
  exception when others then
    raise warning 'ai_budget_release_on_ledger: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists ai_llm_calls_release_budget on public.ai_llm_calls;
create trigger ai_llm_calls_release_budget
  after insert on public.ai_llm_calls
  for each row
  when (new.budget_reservation_id is not null)
  execute function public.ai_budget_release_on_ledger();

revoke execute on function public.ai_budget_reserve(text, text[], int) from public, anon, authenticated;
grant execute on function public.ai_budget_reserve(text, text[], int) to service_role;
revoke execute on function public.ai_budget_release_on_ledger() from public, anon, authenticated;
