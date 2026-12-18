-- 334: 개발 용역과 제휴 모듈 초안 (P0190 I06)
--
-- 사용자 지시 2026-12-19 필수 2. 개발 용역과 제휴 계약을 조립할 모듈이 없었다.
-- 330 과 같은 길로 넣는다: 조항은 전부 **초안(DRAFT)** 이다. 승인본이 없으면 조립은 초안 글을 쓰고
-- 표준 이탈로 잡혀 관리자 승인 뒤에 체결된다. 문장은 「~합니다」 꼴, 계약마다 다른 값은 {{계약.*}} 칸이다.
-- 비밀유지 손해배상 해지 준거법은 common.back 이 이미 들고 있어 여기서 또 넣지 않는다.
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나 — 새 표 없음. crm_contract_clause(326) crm_contract_module(327) 에 행만 넣는다, RLS 켜짐
--   ② 새 창구를 여나 — 아니다
--   ③ 밖에서 온 값을 다루나 — 아니다. 비밀 없음
-- 워크스페이스마다 넣는다. 이미 같은 키가 있으면 건너뛴다 — 손으로 만든 것을 덮지 않는다
--
-- 되돌리기: DELETE FROM crm_contract_module WHERE "createdById" = 'seed:334';
--           DELETE FROM crm_contract_clause WHERE "createdById" = 'seed:334' AND status = 'DRAFT';

WITH clauses(key, title, html) AS (VALUES
  -- 개발 용역
  ('perf.dev.scope', '과업 범위', '<p>① 을은 갑에게 {{계약.용역명}} 개발 용역(이하 「용역」이라 합니다)을 제공합니다.</p><p>② 용역의 범위는 다음과 같고, 자세한 내용은 붙임 1 과업 범위서에 따릅니다.</p><p>{{계약.수행범위}}</p><p>③ 과업 범위를 바꾸려면 갑과 을이 서면으로 합의하고, 바뀐 범위에 따라 대금과 기간을 함께 조정합니다.</p>'),
  ('perf.dev.manpower', '투입 인력과 공수', '<p>① 을이 투입하는 인력과 공수는 다음과 같습니다.</p><p>{{계약.투입인력}}</p><p>② 을은 투입 인력을 바꿀 때 같은 수준 이상의 인력으로 바꾸고 갑에게 미리 서면으로 알립니다.</p><p>③ 갑은 투입 인력이 용역 수행에 현저히 부적합하면 그 이유를 적어 교체를 요청할 수 있고, 을은 정당한 이유가 없으면 따릅니다.</p>'),
  ('perf.dev.delivery', '납품과 검수', '<p>① 을은 붙임 2 일정과 제출물에 따라 산출물을 납품합니다.</p><p>② 갑은 납품을 받은 날부터 {{계약.검수기간}} 안에 다음 기준으로 검수하고 그 결과를 서면으로 알립니다.</p><p>1. 붙임 1 과업 범위서에 적은 기능이 모두 동작합니다.</p><p>2. 갑과 을이 합의한 시험 항목을 통과합니다.</p><p>3. 붙임 2 의 제출물이 모두 제출되었습니다.</p><p>③ 검수에서 불합격한 부분은 을이 고쳐 다시 납품하고, 갑은 같은 기준으로 다시 검수합니다.</p><p>④ 갑이 검수 기간 안에 결과를 알리지 않으면 검수에 합격한 것으로 봅니다.</p>'),
  ('perf.dev.payment', '대금과 지급일', '<p>① 용역 대금은 {{계약.계약금액}} ({{계약.부가세}}) 입니다.</p><p>② 갑은 다음 지급 일정에 따라 대금을 지급합니다.</p><p>{{계약.지급일정}}</p><p>③ 갑은 을이 세금계산서를 발행한 날부터 {{계약.대금지급일}} 안에 을이 지정한 계좌로 지급합니다.</p>'),
  ('perf.dev.warranty', '하자 보수', '<p>① 을은 최종 검수에 합격한 날부터 {{계약.하자보수기간}} 동안 산출물의 하자를 무상으로 보수합니다.</p><p>② 을은 갑에게서 하자를 통지받으면 지체 없이 원인을 확인하고, 갑과 합의한 기한 안에 보수합니다.</p><p>③ 갑의 귀책이나 갑이 임의로 고친 부분에서 생긴 하자는 무상 보수 대상이 아닙니다.</p>'),
  ('perf.dev.delay-penalty', '지체상금', '<p>① 을이 정당한 이유 없이 납품 기한을 넘기면 늦어진 날 하루마다 계약금액에 {{계약.지체상금률}} 을 곱한 금액을 지체상금으로 갑에게 지급합니다.</p><p>② 지체상금의 합계는 계약금액의 100분의 10 을 넘지 않습니다.</p><p>③ 천재지변이나 갑의 귀책으로 늦어진 날은 지체 일수에서 뺍니다.</p>'),
  ('perf.dev.ownership', '산출물의 권리', '<p>① 용역 대금이 모두 지급되면 산출물의 소유권과 저작재산권은 갑에게 넘어갑니다.</p><p>② 을이 용역 전에 이미 가지고 있던 기술과 범용 모듈의 권리는 을에게 남고, 갑은 산출물을 쓰는 데 필요한 범위에서 이를 기한 없이 쓸 수 있습니다.</p>'),
  ('annex.dev-scope', '과업 범위서', '<p>1. 개발 대상: {{계약.용역명}}</p><p>2. 수행 범위</p><p>{{계약.수행범위}}</p><p>3. 투입 인력과 공수</p><p>{{계약.투입인력}}</p>'),
  ('annex.dev-schedule', '일정과 제출물', '<p>1. 용역 기간: {{계약.시작일}} 부터 {{계약.끝일}} 까지</p><p>2. 제출물</p><p>{{계약.제출물}}</p><p>3. 검수 기간: 납품을 받은 날부터 {{계약.검수기간}}</p>'),
  -- 제휴
  ('perf.pt.roles', '역할 분담', '<p>① 갑과 을은 이 계약의 제휴 사업(이하 「제휴 사업」이라 합니다)을 위하여 다음과 같이 역할을 나눕니다.</p><p>{{계약.역할분담}}</p><p>② 각 당사자는 자기 역할에 드는 비용을 스스로 부담합니다. 다만 갑과 을이 서면으로 따로 정한 비용은 그에 따릅니다.</p>'),
  ('perf.pt.revenue', '수익 배분', '<p>① 제휴 사업에서 생긴 수익은 다음과 같이 나눕니다.</p><p>{{계약.수익배분}}</p><p>② 수익은 고객에게서 실제로 받은 금액에서 환불과 결제 수수료를 뺀 금액을 기준으로 셉니다.</p>'),
  ('perf.pt.settlement', '정산 주기와 통보일', '<p>① 갑과 을은 {{계약.정산주기}} 마다 수익을 정산합니다.</p><p>② 정산을 맡은 당사자는 정산 기간이 끝난 뒤 {{계약.정산통보일}} 까지 정산서를 상대방에게 보냅니다.</p><p>③ 상대방은 정산서를 받은 날부터 7일 안에 이의를 제기할 수 있고, 그 기간이 지나면 정산서를 확정합니다.</p><p>④ 확정된 금액은 세금계산서를 받은 날부터 {{계약.대금지급일}} 안에 지급합니다.</p>'),
  ('perf.pt.books', '정산 장부 열람', '<p>① 각 당사자는 제휴 사업의 매출과 정산에 관한 장부와 증빙을 계약이 끝난 뒤 3년 동안 보관합니다.</p><p>② 각 당사자는 7일 전에 서면으로 알리고 영업시간 안에 상대방의 정산 장부와 증빙을 열람할 수 있습니다.</p><p>③ 열람 결과 정산 금액이 100분의 5 넘게 적게 지급된 것이 확인되면 덜 지급한 당사자가 차액과 열람 비용을 부담합니다.</p>'),
  ('perf.pt.trademark', '상표 사용', '<p>① 각 당사자는 제휴 사업을 알리는 데 필요한 범위에서만 상대방의 상호와 상표를 쓸 수 있습니다.</p><p>② 상대방의 상호와 상표를 쓴 홍보물은 내보내기 전에 상대방의 서면 승인을 받습니다.</p><p>③ 이 계약은 상표권을 넘기거나 이 조항 밖의 사용을 허락하지 않으며, 계약이 끝나면 지체 없이 사용을 멈춥니다.</p>'),
  ('perf.pt.non-exclusive', '비독점', '<p>① 이 계약은 독점 계약이 아닙니다. 각 당사자는 제3자와 같거나 비슷한 제휴를 맺을 수 있습니다.</p><p>② 다만 이 계약으로 알게 된 상대방의 고객 정보와 영업 비밀을 그 제휴에 쓰지 않습니다.</p>')
)
INSERT INTO crm_contract_clause ("id", "workspaceId", "key", "lang", "versionNo", "title", "html", "status", "createdById", "updatedAt")
SELECT gen_random_uuid()::text, w.id, c.key, 'ko', 1, c.title, c.html, 'DRAFT', 'seed:334', CURRENT_TIMESTAMP
FROM crm_workspace w CROSS JOIN clauses c
WHERE NOT EXISTS (
  SELECT 1 FROM crm_contract_clause x WHERE x."workspaceId" = w.id AND x."key" = c.key AND x."lang" = 'ko'
);

WITH modules(key, kind, title, clause_keys, enable_when, is_active, position) AS (VALUES
  ('perf.dev-service', 'PERFORMANCE', '개발 용역', ARRAY['perf.dev.scope', 'perf.dev.manpower', 'perf.dev.delivery', 'perf.dev.payment', 'perf.dev.warranty', 'perf.dev.delay-penalty', 'perf.dev.ownership'], NULL::jsonb, true, 16),
  ('perf.partnership', 'PERFORMANCE', '제휴', ARRAY['perf.pt.roles', 'perf.pt.revenue', 'perf.pt.settlement', 'perf.pt.books', 'perf.pt.trademark', 'perf.pt.non-exclusive'], NULL, true, 17),
  ('annex.dev-service', 'ANNEX', '개발 용역 붙임 (과업 범위서, 일정과 제출물)', ARRAY['annex.dev-scope', 'annex.dev-schedule'], NULL, true, 52)
)
INSERT INTO crm_contract_module ("id", "workspaceId", "key", "kind", "title", "clauseKeys", "enableWhen", "isActive", "position", "createdById", "updatedAt")
SELECT gen_random_uuid()::text, w.id, m.key, m.kind, m.title, m.clause_keys, m.enable_when, m.is_active, m.position, 'seed:334', CURRENT_TIMESTAMP
FROM crm_workspace w CROSS JOIN modules m
WHERE NOT EXISTS (
  SELECT 1 FROM crm_contract_module x WHERE x."workspaceId" = w.id AND x."key" = m.key
);
