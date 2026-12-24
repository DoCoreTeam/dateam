'use server'

import { google } from 'googleapis'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { getTokens, refreshTokenIfNeeded } from '@/lib/google-drive'
import type { AiChatProviderId } from '@/types/database'
import { readVercelConfig, VERCEL_META } from '@/lib/vercel/config'
import { fetchProject, VercelApiError } from '@/lib/vercel/api'
import { fetchKoraeximJson } from '@/lib/gpu/koreaexim'
import { isAiProviderId, AI_PROVIDER_IDS, getProviderSpec, type AiProviderId } from '@/lib/ai/provider-catalog'
import { isProviderDisabled, withProviderDisabled } from '@/lib/ai/provider-disabled'
import { META_PROVIDER_ORDER_KEY } from '@/lib/ai-chat/registry'
import {
  validateProviderKey,
  withProviderKey,
  withProviderModel,
  withoutProviderKey,
  readProviderKey,
  describeKeySaved,
  maskKey,
  describeConnection,
  describeProviderDisabled,
  readProviderModel,
  type ConnectionProbe,
  describeConnectionFailed,
  describeMissingKey,
  describeKeyRemovalAt,
  metaAfterKeyChange,
  validateKeyLabel,
} from '@/lib/ai/provider-keys'
import {
  listKeys, addKey, deleteKey, moveKey, setKeyActive, setKeyPaid, firstKeyValue,
  type KeyView,
} from '@/lib/ai/key-store'
import { getProvider } from '@/lib/ai-chat/registry'
import { getProviderErrorDetail } from '@/lib/ai-chat/probe-result'
import { EXPENSE_OCR_MODEL_META, isValidModelName, isOcrCapableModel } from '@/lib/expense/ocr-model'
import { EXPENSE_OCR_MODEL_TERMS } from '@/lib/terms/expense'
import { checkOcrModelWithStoredKey, readOcrModelHealth } from '@/lib/expense/ocr-model-health'
import type { OcrModelHealth } from '@/lib/expense/ocr-model'

// 회의 녹음 전사 설정 — 키가 아니라 전사 갈래의 값이라 공급자 창구와 따로 둔다
// (키 자체는 Groq 공급자 키를 그대로 쓴다)
const TRANSCRIPTION_MODEL_META = 'stt_model'

// 원장에 남길 본인 id. requireAdmin 을 지난 뒤에만 부른다
async function currentUserId(): Promise<string | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return user?.id ?? null
}

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const adminClient = createAdminClient()
  const { data: profile } = await adminClient
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .is('deleted_at', null)
    .single() as unknown as { data: { role: string } | null }

  return profile?.role === 'admin' ? adminClient : null
}

async function getMetaValue(client: ReturnType<typeof createAdminClient>): Promise<Record<string, unknown>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (client as any)
    .from('org_content')
    .select('value')
    .eq('key', 'META')
    .single()
  return (data?.value as Record<string, unknown>) ?? {}
}

async function setMetaValue(
  client: ReturnType<typeof createAdminClient>,
  meta: Record<string, unknown>
): Promise<{ error: unknown }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (client as any)
    .from('org_content')
    .upsert({ key: 'META', value: meta }, { onConflict: 'key' })
}

// ── DB 연결 설정 (PostgreSQL 연결 문자열) — Gemini 키와 동일 패턴 ──
// (마스킹은 클라이언트(DbSettings)·page.tsx에서 직접 수행 — 'use server' 파일은 async export만 허용)

/**
 * 관리자에게 2단계 인증을 요구할지 저장한다.
 *
 * 읽는 코드(lib/auth/mfa.ts)와 강제하는 코드(middleware.ts)는 이미 있었는데
 * **켜는 자리가 없었다.** 여기가 그 자리다.
 */
export async function saveMfaRequiredForAdmin(next: boolean): Promise<{ ok: boolean; error?: string }> {
  const db = await requireAdmin()
  if (!db) return { ok: false, error: '관리자 권한이 필요합니다' }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (db as any)
    .from('system_settings')
    .upsert({ key: 'mfa_required_for_admin', value: next ? 'true' : 'false' }, { onConflict: 'key' })

  if (error) return { ok: false, error: error.message }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function saveDbUrl(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const dbUrl = (formData.get('dbUrl') as string)?.trim()
  if (!dbUrl) return { ok: false, error: 'DB 연결 문자열을 입력해주세요' }
  if (!/^postgres(ql)?:\/\//i.test(dbUrl)) return { ok: false, error: 'postgresql:// 형식이어야 합니다' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, db_connection_url: dbUrl })
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function deleteDbUrl(): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  delete meta.db_connection_url
  const { error } = await setMetaValue(client, meta)
  if (error) return { ok: false, error: '삭제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

// DB 헬스체크 — 저장된 연결 문자열로 실제 접속해 SELECT 1
export async function checkDbHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const dbUrl = meta.db_connection_url as string | undefined
  if (!dbUrl) return { ok: false, message: 'DB 연결 문자열을 먼저 저장해주세요' }

  const { Client } = await import('pg')
  const pg = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 8000, ssl: { rejectUnauthorized: false } })
  const t0 = Date.now()
  try {
    await pg.connect()
    const r = await pg.query('select version()')
    const ver = String(r.rows?.[0]?.version ?? '').split(' ').slice(0, 2).join(' ')
    return { ok: true, message: `연결 성공 (${Date.now() - t0}ms · ${ver})` }
  } catch (e) {
    return { ok: false, message: `연결 실패: ${e instanceof Error ? e.message : '알 수 없는 오류'}` }
  } finally {
    try { await pg.end() } catch { /* noop */ }
  }
}

export async function saveTokenAlertThreshold(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const raw = (formData.get('threshold') as string)?.replace(/,/g, '').trim()
  const threshold = parseInt(raw, 10)
  if (isNaN(threshold) || threshold < 0) return { ok: false, error: '올바른 숫자를 입력해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, ai_token_alert_threshold: threshold })

  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function saveKoraeximKey(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const apiKey = (formData.get('apiKey') as string)?.trim()
  if (!apiKey) return { ok: false, error: 'API 키를 입력해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, koreaexim_api_key: apiKey })

  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function deleteKoraeximKey(): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  delete meta.koreaexim_api_key
  const { error } = await setMetaValue(client, meta)

  if (error) return { ok: false, error: '삭제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function checkKoraeximHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const apiKey = meta.koreaexim_api_key as string | undefined
  if (!apiKey) return { ok: false, message: '저장된 API 키가 없습니다' }

  try {
    const today = new Date().toLocaleDateString('sv', { timeZone: 'Asia/Seoul' }).replace(/-/g, '')
    // 호출은 lib/gpu/koreaexim(SSOT) — 그 서버가 중간 인증서를 안 보내서 기본 fetch 는
    //   Node 에서 TLS 검증에 실패한다. 예전엔 그 실패가 「네트워크 오류」로만 보여서
    //   키가 멀쩡한데도 연결 테스트가 늘 빨간불이었다(실측 2026-09-03).
    const json = await fetchKoraeximJson(apiKey, today) as unknown[] | null
    if (json == null) return { ok: false, message: 'API 응답을 받지 못했습니다 (잠시 후 다시 시도해 주세요)' }
    if (!Array.isArray(json)) return { ok: false, message: '비정상 응답 (API 키를 확인해주세요)' }
    if (json.length === 0) return { ok: false, message: '데이터 없음 (휴장일이거나 키가 유효하지 않습니다)' }
    const usdRow = (json as Record<string, string>[]).find((r) => r.cur_unit === 'USD')
    if (!usdRow) return { ok: false, message: '연결 성공: USD 환율 데이터 없음' }
    return { ok: true, message: `연결 성공: 오늘 USD/KRW: ${usdRow.deal_bas_r}원` }
  } catch {
    return { ok: false, message: '네트워크 오류가 발생했습니다' }
  }
}

/**
 * Google Drive 연결 확인.
 * 다른 연동 카드와 동일하게 **버튼을 눌렀을 때만** 외부를 호출한다.
 * (진입 시 자동 조회하던 것을 v0.7.439에서 제거 — 카드마다 동작이 갈리면 안 된다, §2-5)
 * 토큰 유효성까지 봐야 "연결됨"이 참인지 알 수 있으므로 about.get으로 실제 호출한다.
 */
export async function checkGoogleDriveHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const tokens = await getTokens()
  if (!tokens) return { ok: false, message: '연결된 Google 계정이 없습니다' }

  try {
    const auth = await refreshTokenIfNeeded()
    const drive = google.drive({ version: 'v3', auth })
    const { data } = await drive.about.get({ fields: 'user(emailAddress),storageQuota(limit,usage)' })

    const email = data.user?.emailAddress ?? tokens.accountEmail
    const { limit, usage } = data.storageQuota ?? {}
    if (limit && usage) {
      const gb = (n: string) => (Number(n) / 1024 ** 3).toFixed(1)
      return { ok: true, message: `연결 성공: ${email} · 사용량 ${gb(usage)}GB / ${gb(limit)}GB` }
    }
    return { ok: true, message: `연결 성공: ${email}` }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : ''
    // 리프레시 토큰이 만료·철회된 경우가 가장 흔하다 — 무엇을 해야 하는지까지 알려준다
    if (/invalid_grant|Token has been expired or revoked/i.test(msg)) {
      return { ok: false, message: '인증이 만료되었습니다. [변경]으로 Google 계정을 다시 연결해주세요' }
    }
    if (/insufficient|403/i.test(msg)) {
      return { ok: false, message: '권한이 부족합니다. 다시 연결하며 드라이브 접근을 허용해주세요' }
    }
    return { ok: false, message: msg ? `연결 실패: ${msg}` : '네트워크 오류가 발생했습니다' }
  }
}

// ── 채팅 기본 공급자 ──


/* ── AI 공급자 키 창구 한 벌 ─────────────────────────────────
   저장 삭제 모델저장 연결확인 넷을 공급자 id 하나로 받는다. 규칙(접두사·무엇이 함께 멈추는지·
   뭐라고 말할지)은 lib/ai/provider-keys 에, 모델 목록을 부르는 방법은 레지스트리 어댑터에 있다 —
   여기서는 권한과 DB 왕복만 한다. 예전에는 이 넷이 공급자마다 한 벌씩, 모두 열여섯 벌이었다. */

export async function saveProviderKey(
  provider: AiProviderId,
  formData: FormData,
): Promise<{ ok: boolean; error?: string; message?: string; masked?: string }> {
  const raw = (formData.get('apiKey') as string) ?? ''

  const check = validateProviderKey(provider, raw)
  if (!check.ok) return { ok: false, error: check.error }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, withProviderKey(provider, raw, meta))
  if (error) {
    console.error('[settings] 공급자 키 저장 실패', provider, error)
    return { ok: false, error: '저장 중 오류가 발생했습니다' }
  }

  revalidatePath('/admin/settings')
  // 가림값은 서버가 만든다 — 화면이 원문 키를 들고 마스크를 만들면 그 키가 화면 상태에 남는다
  return { ok: true, message: describeKeySaved(provider, raw), masked: maskKey(raw) }
}

export async function deleteProviderKey(
  provider: AiProviderId,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { meta: next, warning } = withoutProviderKey(provider, meta)
  const { error } = await setMetaValue(client, next)
  if (error) return { ok: false, error: '삭제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  // 무엇이 함께 멈추는지 말한다 — Groq 을 「AI 공급자」로만 알고 해제하면 회의 전사가 조용히 멈춘다
  return { ok: true, message: warning ?? undefined }
}

/**
 * 이 공급자를 쓸지 말지. **키는 안 건드린다.**
 *
 * 왜 따로 있나: 끄는 길이 「연결 해제」(키 삭제) 하나뿐이었다. 그런데 키 표에 든
 * 그 한 벌이 유일한 사본이라, 지우면 되돌릴 때 공급자 콘솔에서 다시 받아 와야 한다.
 * 「안 쓴다」와 「키를 버린다」는 다른 결정이다 (실측 2026-10-02 OpenAI 크레딧 소진).
 */
export async function setProviderEnabled(
  provider: AiProviderId,
  enabled: boolean,
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }
  // 밖에서 온 값이다. 명세에 없는 id 는 여기서 끝낸다 (S4)
  if (!AI_PROVIDER_IDS.includes(provider)) return { ok: false, error: '모르는 AI 공급자입니다' }

  const meta = await getMetaValue(client)
  const next = withProviderDisabled(meta, provider, !enabled)
  const { error } = await setMetaValue(client, next)
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  const label = getProviderSpec(provider).label
  return {
    ok: true,
    message: enabled
      ? `${label} 공급자를 다시 켰습니다`
      : `${label} 공급자를 안 쓰기로 했습니다. 키는 그대로 두었으니 언제든 다시 켤 수 있습니다`,
  }
}

/* ── 키 여러 줄 ─────────────────────────────────────────────────
   위의 넷은 「키 하나」 시절의 창구다(META 한 칸). 아래 다섯은 표를 본다.
   META 칸은 **지우지 않고 첫 줄과 맞춘다** — 그 칸을 직접 읽는 자리가 아직 마흔이라,
   표만 고치면 화면에서는 지운 키로 그 마흔이 계속 돈다. */

/** 표를 고친 뒤 META 의 기존 칸을 첫 줄과 맞춘다. 실패해도 표 변경은 이미 끝났다 */
async function syncMetaFirstKey(
  client: NonNullable<Awaited<ReturnType<typeof requireAdmin>>>,
  provider: AiProviderId,
): Promise<void> {
  try {
    const meta = await getMetaValue(client)
    await setMetaValue(client, metaAfterKeyChange(provider, await firstKeyValue(provider), meta))
  } catch (e) {
    console.error('[settings] META 첫 키 동기화 실패', provider, e)
  }
}

export async function listProviderKeys(
  provider: AiProviderId,
): Promise<{ ok: boolean; error?: string; keys?: KeyView[] }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }
  try {
    // KeyView 에는 가림값만 있다 — 원문 키는 이 응답에 담기지 않는다
    return { ok: true, keys: await listKeys(provider) }
  } catch (e) {
    console.error('[settings] 키 목록 읽기 실패', provider, e)
    return { ok: false, error: '키 목록을 읽지 못했습니다' }
  }
}

export async function addProviderKeyRow(
  provider: AiProviderId,
  formData: FormData,
): Promise<{ ok: boolean; error?: string; keys?: KeyView[] }> {
  const label = ((formData.get('label') as string) ?? '').trim()
  const raw = ((formData.get('apiKey') as string) ?? '').trim()
  // 체크상자는 안 켜면 폼에 아예 안 실린다. 없으면 무료로 본다 — 모르는 키로 결제하지 않는다
  const isPaid = formData.get('isPaid') === 'on'

  const keyCheck = validateProviderKey(provider, raw)
  if (!keyCheck.ok) return { ok: false, error: keyCheck.error }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  try {
    const existing = await listKeys(provider)
    const labelCheck = validateKeyLabel(label, existing.map((k) => k.label))
    if (!labelCheck.ok) return { ok: false, error: labelCheck.error }

    await addKey(provider, label, raw, isPaid)
    await syncMetaFirstKey(client, provider)
    revalidatePath('/admin/settings')
    return { ok: true, keys: await listKeys(provider) }
  } catch (e) {
    console.error('[settings] 키 추가 실패', provider, e)
    return { ok: false, error: '키를 저장하지 못했습니다' }
  }
}

export async function deleteProviderKeyRow(
  provider: AiProviderId,
  id: string,
): Promise<{ ok: boolean; error?: string; message?: string; keys?: KeyView[] }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  try {
    await deleteKey(provider, id)
    await syncMetaFirstKey(client, provider)
    const keys = await listKeys(provider)
    revalidatePath('/admin/settings')
    // 무엇이 함께 멈추는지는 **마지막 하나를 지울 때만** 말한다. 거짓 경고는 두 번째부터 안 읽힌다
    return { ok: true, message: describeKeyRemovalAt(provider, keys.length) ?? undefined, keys }
  } catch (e) {
    console.error('[settings] 키 삭제 실패', provider, e)
    return { ok: false, error: '키를 삭제하지 못했습니다' }
  }
}

export async function moveProviderKeyRow(
  provider: AiProviderId,
  id: string,
  direction: 'up' | 'down',
): Promise<{ ok: boolean; error?: string; keys?: KeyView[] }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  try {
    await moveKey(provider, id, direction)
    await syncMetaFirstKey(client, provider)
    revalidatePath('/admin/settings')
    return { ok: true, keys: await listKeys(provider) }
  } catch (e) {
    console.error('[settings] 키 순서 변경 실패', provider, e)
    return { ok: false, error: '순서를 바꾸지 못했습니다' }
  }
}

export async function toggleProviderKeyRow(
  provider: AiProviderId,
  id: string,
  active: boolean,
): Promise<{ ok: boolean; error?: string; keys?: KeyView[] }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  try {
    await setKeyActive(provider, id, active)
    await syncMetaFirstKey(client, provider)
    revalidatePath('/admin/settings')
    return { ok: true, keys: await listKeys(provider) }
  } catch (e) {
    console.error('[settings] 키 사용 여부 변경 실패', provider, e)
    return { ok: false, error: '바꾸지 못했습니다' }
  }
}

/**
 * 유료 표시를 바꾼다.
 *
 * **requireAdmin 이 먼저다.** 이 아래는 `createAdminClient` 라 RLS 를 통째로 지나간다(S2) —
 * 사람 확인을 빼면 로그인만 한 누구나 공급자 키의 소진 순서를 바꿀 수 있고,
 * 그 결과는 화면이 아니라 다음 달 청구서에 나타나 알아채기까지 오래 걸린다.
 *
 * 순서가 바뀌면 첫 줄도 바뀌므로 META 를 다시 맞춘다 — 그 칸을 직접 읽는 자리가 아직 마흔이다.
 */
export async function setProviderKeyPaid(
  provider: AiProviderId,
  id: string,
  paid: boolean,
): Promise<{ ok: boolean; error?: string; keys?: KeyView[] }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  try {
    await setKeyPaid(provider, id, paid)
    await syncMetaFirstKey(client, provider)
    revalidatePath('/admin/settings')
    return { ok: true, keys: await listKeys(provider) }
  } catch (e) {
    console.error('[settings] 키 유료 표시 변경 실패', provider, e)
    return { ok: false, error: '바꾸지 못했습니다' }
  }
}

export async function saveProviderModel(
  provider: AiProviderId,
  model: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!model) return { ok: false, error: '모델을 선택해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, withProviderModel(provider, model, meta))
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

/** 저장된 키로 모델 목록을 받아 온다. 부르는 방법은 공급자 어댑터가 안다 */
export async function listProviderModels(
  provider: AiProviderId,
): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const apiKey = readProviderKey(provider, await getMetaValue(client))
  if (!apiKey) return { ok: false, error: 'API 키를 먼저 저장해주세요' }

  try {
    return { ok: true, models: await getProvider(provider).listModels(apiKey) }
  } catch (e) {
    console.error('[settings] 모델 목록 조회 실패', provider, e)
    return { ok: false, error: describeConnectionFailed(provider, statusOf(e), getProviderErrorDetail(e).detail) }
  }
}

export async function checkProviderConnection(
  provider: AiProviderId,
): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  /*
    안 쓰기로 한 공급자는 **찌르지 않는다.** 벤더에 호출을 보내는 자리라서,
    안 쓰기로 해 놓고도 확인 단추 때문에 계속 불리면 그 결정이 지켜지지 않는 것이다.
  */
  if (isProviderDisabled(meta, provider)) return { ok: false, message: describeProviderDisabled(provider) }
  const apiKey = readProviderKey(provider, meta)
  if (!apiKey) return { ok: false, message: describeMissingKey(provider) }

  try {
    const adapter = getProvider(provider)
    const models = await adapter.listModels(apiKey)

    /*
      **목록만 보고 성공이라 하지 않는다.**

      `models.list` 는 크레딧이 0원이어도 된다. 실측 2026-10-01 에 그래서 이 창구가
      「120개 모델 사용 가능」이라고 적었고, 같은 화면의 모델 선택 창은 같은 키로
      「전부 사용 불가」라고 적었다. 한 번 불러 보면 그 모순이 사라진다.

      부르는 모델은 **지금 설정된 그 모델**이다. 아무거나 고르면 사용자가 실제로 쓰는
      모델이 막혀 있어도 초록으로 보인다. 설정이 없으면 목록의 첫 모델로 대신한다.
    */
    const model = readProviderModel(provider, meta) ?? models[0] ?? null
    let probe: ConnectionProbe | null = null
    if (adapter.probeModel && model) {
      const r = await adapter.probeModel(apiKey, model)
      // 사유는 classifyModelProbeFailure 가 만든 고정 문장이다 — 공급자 원문이 아니다 (S3)
      probe = { model, availability: r.availability ?? 'unknown', reason: r.reason ?? null }
    }
    return describeConnection(provider, { modelCount: models.length, probe })
  } catch (e) {
    console.error('[settings] 연결 확인 실패', provider, e)
    return { ok: false, message: describeConnectionFailed(provider, statusOf(e), getProviderErrorDetail(e).detail) }
  }
}

/** 공급자 SDK 가 던진 오류에서 상태 코드만 꺼낸다. 원문은 키 조각이 섞여 올 수 있어 흘리지 않는다 */
function statusOf(e: unknown): number | undefined {
  const status = (e as { status?: unknown })?.status
  return typeof status === 'number' ? status : undefined
}

/** 회의 녹음 전사 모델. Groq 키를 쓰지만 채팅 모델과는 다른 값이다 */
export async function saveTranscriptionModel(model: string): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const next = { ...meta }
  // 비워 두면 코드 기본값(정확도 우선)을 쓴다 — 빈 문자열을 저장해 두면
  // "설정했는데 왜 이 모델이지"를 아무도 설명 못 한다.
  if (model.trim()) next[TRANSCRIPTION_MODEL_META] = model.trim()
  else delete next[TRANSCRIPTION_MODEL_META]

  const { error } = await setMetaValue(client, next)
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

/**
 * 영수증 판독 모델을 저장한다. 비우면 칸을 지워 공통 Gemini 모델을 따른다.
 * 관리자만 지난다, 값은 모델 이름 형식만 받는다 (ocr-model.ts isValidModelName).
 * 저장 전에 판독이 쓰는 키로 그 모델을 한 번 불러 본다 (8초 상한): 그 키로 없는 모델(404 400 403)이면 거절,
 * 바쁨(429 503 시간 초과 예산 거절)이나 키 거부면 경고와 함께 저장. 키와 응답 본문은 돌려주지 않는다.
 */
export async function saveExpenseOcrModel(
  model: string,
): Promise<{ ok: boolean; error?: string; warning?: string; health?: OcrModelHealth }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  if (typeof model !== 'string') return { ok: false, error: EXPENSE_OCR_MODEL_TERMS.invalidName }
  const name = model.trim()
  if (name && !isValidModelName(name)) return { ok: false, error: EXPENSE_OCR_MODEL_TERMS.invalidName }
  if (name && !isOcrCapableModel(name)) return { ok: false, error: EXPENSE_OCR_MODEL_TERMS.notOcrModel }

  let warning: string | undefined
  const actorId = await currentUserId()
  if (name) {
    const check = await checkOcrModelWithStoredKey(name, { fresh: true, actorId })
    if (check.state === 'gone') return { ok: false, error: EXPENSE_OCR_MODEL_TERMS.unreachable(check.status) }
    if (check.state === 'busy') warning = EXPENSE_OCR_MODEL_TERMS.savedButBusy
    if (check.state === 'unchecked') warning = EXPENSE_OCR_MODEL_TERMS.savedUnchecked
    if (check.state === 'keyRejected') warning = EXPENSE_OCR_MODEL_TERMS.savedKeyRejected
  }

  const meta = await getMetaValue(client)
  const next = { ...meta }
  if (name) next[EXPENSE_OCR_MODEL_META] = name
  else delete next[EXPENSE_OCR_MODEL_META]

  const { error } = await setMetaValue(client, next)
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  // 저장 확인 결과를 공유 기록에 갈아 끼우고 카드에 바로 돌려준다 (방금 확인한 기억을 써서 다시 부르지 않는다)
  const health = await readOcrModelHealth(next, { actorId, fresh: true })
  revalidatePath('/admin/settings')
  return warning ? { ok: true, warning, health } : { ok: true, health }
}

/**
 * 영수증 판독 모델을 지금 키로 부를 수 있는지 확인한다. 설정 카드가 열릴 때 부른다 (페이지 렌더를 묶지 않게).
 * 결과는 5분 동안 인스턴스 사이에 나눠 쓴다 (lib/expense/ocr.ts readOcrModelHealth). 관리자만 지난다.
 */
export async function checkExpenseOcrModel(): Promise<{ ok: boolean; error?: string; health?: OcrModelHealth }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }
  const meta = await getMetaValue(client)
  return { ok: true, health: await readOcrModelHealth(meta, { actorId: await currentUserId() }) }
}
/**
 * 폴백 순서를 저장한다. 앞에 있는 공급자부터 시도한다.
 *
 * 저장값은 명세의 부분집합이면 된다 — 순서에 없는 공급자는 registry 가 명세 순서 뒤에 붙인다.
 * 그래서 공급자를 하나 더해도 순서가 비지 않고, 조직이 고른 순서도 안 깨진다.
 */
export async function saveAiProviderOrder(
  order: AiProviderId[],
): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const clean = order.filter(isAiProviderId)
  if (clean.length !== order.length) return { ok: false, error: '등록되지 않은 공급자가 순서에 있습니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, [META_PROVIDER_ORDER_KEY]: clean })
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function saveAiChatDefaultProvider(
  provider: AiChatProviderId | '',
): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  if (provider === '') {
    delete meta.ai_chat_default_provider // 빈 값이면 키 제거(폴백=첫 available)
  } else {
    meta.ai_chat_default_provider = provider
  }
  const { error } = await setMetaValue(client, meta)
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

// ── YouTube Data API 키 — Gemini 키와 같은 저장소(META), 같은 패턴 ──
// 왜 필요한가: 키가 없으면 채널 수집이 RSS(최근 15개)로 묶인다.
// 543개 올린 채널을 15개로 판단하게 되므로, 키 입력 자리가 없으면 제품이 반쪽이다.

export async function saveYoutubeKey(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const apiKey = (formData.get('apiKey') as string)?.trim()
  if (!apiKey) return { ok: false, error: 'API 키를 입력해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, youtube_api_key: apiKey })

  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

export async function deleteYoutubeKey(): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  delete meta.youtube_api_key
  const { error } = await setMetaValue(client, meta)

  if (error) return { ok: false, error: '삭제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  return { ok: true }
}

/**
 * YouTube Data API 연결 확인.
 * 연결 테스트는 카드마다 있고 없고가 갈리면 안 된다(§UI 시스템) — 가능한 연동은 전부 제공한다.
 * 쿼터를 아끼려고 videos.list 1건(1유닛)만 부른다.
 */
export async function checkYoutubeHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const apiKey = meta.youtube_api_key as string | undefined
  if (!apiKey) return { ok: false, message: '저장된 API 키가 없습니다' }

  try {
    const res = await fetch(
      `https://youtube.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(apiKey)}`,
      { cache: 'no-store' },
    )
    if (res.ok) return { ok: true, message: '연결 성공: 채널 전체 수집을 쓸 수 있습니다' }

    const err = await res.json().catch(() => ({})) as { error?: { message?: string } }
    const msg = err?.error?.message ?? res.statusText
    // 프로젝트에서 API가 꺼져 있는 경우가 가장 흔하다 — 무엇을 해야 하는지까지 알려준다
    if (/has not been used in project|is disabled/i.test(msg)) {
      return { ok: false, message: 'Google Cloud 프로젝트에서 YouTube Data API v3가 꺼져 있습니다' }
    }
    return { ok: false, message: `API 오류: ${msg}` }
  } catch {
    return { ok: false, message: '네트워크 오류가 발생했습니다' }
  }
}

// ── 음성 인식(STT) 키 — 회의 녹음 전사에 쓴다 ──
// 왜 여기인가: CRM 은 키를 갖지 않는다는 기존 원칙과 같은 자리다. Gemini·Claude·OpenAI 키가
// 이미 여기 있고, 회의노트(사내)와 영업 CRM 이 **같은 키 하나**를 쓴다.
// 키가 없으면 녹음은 되는데 전사가 영영 안 된다 — 그래서 입력 자리가 반드시 있어야 한다.

// ── Vercel 로그 연동 — 배포·서버 로그를 우리 화면에서 읽는다 ──
//
// 왜 여기인가: 다른 외부 연동과 **같은 자리·같은 모양**이다(§2-5). 카드마다 저장 방식이 갈리면
// 관리자는 매번 "이건 어떻게 저장하지"를 다시 배운다.
//
// 왜 환경변수가 아닌가: 이 값이 필요한 이유가 "배포 대시보드에 안 들어가고 보려고"인데,
// 환경변수로 두면 넣을 수 있는 사람이 다시 대시보드에 들어갈 수 있는 사람으로 좁혀진다.

export async function saveVercelKey(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const token = (formData.get('token') as string)?.trim()
  const projectId = (formData.get('projectId') as string)?.trim()
  const teamId = ((formData.get('teamId') as string) ?? '').trim()

  if (!token) return { ok: false, error: '토큰을 입력해주세요' }
  if (!projectId) return { ok: false, error: '프로젝트 ID(또는 이름)를 입력해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const next: Record<string, unknown> = {
    ...meta,
    [VERCEL_META.token]: token,
    [VERCEL_META.projectId]: projectId,
  }
  // 팀 ID 는 개인 프로젝트엔 없다. 빈 문자열을 남겨 두면 "설정했는데 왜 안 되지"가 된다
  if (teamId) next[VERCEL_META.teamId] = teamId
  else delete next[VERCEL_META.teamId]

  const { error } = await setMetaValue(client, next)
  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  revalidatePath('/admin/system-log')
  return { ok: true }
}

export async function deleteVercelKey(): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  delete meta[VERCEL_META.token]
  delete meta[VERCEL_META.projectId]
  delete meta[VERCEL_META.teamId]
  const { error } = await setMetaValue(client, meta)

  if (error) return { ok: false, error: '연결 해제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  revalidatePath('/admin/system-log')
  return { ok: true }
}

/**
 * 연결 확인. 프로젝트 한 건을 읽어 본다 — 토큰·프로젝트·팀 셋을 **한 번에** 검증하는
 * 가장 싼 호출이고, 아무것도 바꾸지 않는다.
 */
export async function checkVercelHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const cfg = readVercelConfig(await getMetaValue(client))
  if (!cfg.ok) return { ok: false, message: cfg.message }

  try {
    const project = await fetchProject(cfg.config)
    return { ok: true, message: `연결 성공: 프로젝트 「${project.name}」의 배포·서버 로그를 읽습니다` }
  } catch (e) {
    // 실패 사유를 그대로 전한다. "연결 실패"만 말하면 관리자가 다음에 할 일을 모른다
    return { ok: false, message: e instanceof VercelApiError ? e.message : 'Vercel에 연결하지 못했습니다' }
  }
}

// ── 나라장터(공공데이터포털) 서비스 키 — 입찰 공고를 모으는 데 쓴다 ──
//
// 왜 여기인가: 외부 API 키는 **여기 한 곳**이다(§2-5). YouTube·수출입은행·Vercel 과 같은 자리,
// 같은 모양이다. 처음에는 RFP 레이더 화면에 입력칸을 뒀다가 사용자에게 지적받고 옮겼다 —
// 카드마다 저장 방식이 갈리면 관리자는 매번 「이건 어디서 넣지」를 다시 찾는다.
//
// 키가 없으면 레이더가 나라장터 공고를 **한 건도** 못 가져온다. 기관 자체 사이트는 키 없이 돈다.

export async function saveG2bKey(formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const apiKey = (formData.get('apiKey') as string)?.trim()
  if (!apiKey) return { ok: false, error: '서비스 키를 입력해주세요' }

  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const { error } = await setMetaValue(client, { ...meta, g2bServiceKey: apiKey })

  if (error) return { ok: false, error: '저장 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  revalidatePath('/rfp/radar')
  return { ok: true }
}

export async function deleteG2bKey(): Promise<{ ok: boolean; error?: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, error: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  delete meta.g2bServiceKey
  const { error } = await setMetaValue(client, meta)

  if (error) return { ok: false, error: '삭제 중 오류가 발생했습니다' }

  revalidatePath('/admin/settings')
  revalidatePath('/rfp/radar')
  return { ok: true }
}

/**
 * 나라장터 연결 확인.
 *
 * 목록을 1건만 부른다 — 연결과 권한만 보면 되고, 크게 부르면 확인 한 번이 쿼터를 먹는다.
 * **키가 틀렸을 때와 서비스가 죽었을 때를 구분해서 말한다** — 둘 다 「안 됩니다」로 보이면
 * 관리자가 무엇을 고쳐야 하는지 모른다.
 */
export async function checkG2bHealth(): Promise<{ ok: boolean; message: string }> {
  const client = await requireAdmin()
  if (!client) return { ok: false, message: '관리자 권한이 필요합니다' }

  const meta = await getMetaValue(client)
  const serviceKey = meta.g2bServiceKey as string | undefined
  if (!serviceKey) return { ok: false, message: '저장된 서비스 키가 없습니다' }

  const { searchNotices, inquiryRange } = await import('@/lib/rfp/g2b/client')
  const { from, to } = inquiryRange(Date.now(), 1)
  const res = await searchNotices({ serviceKey, from, to, numOfRows: 1 })

  if (res.ok) {
    return { ok: true, message: `연결 성공: 최근 하루 공고 ${res.data.totalCount}건을 볼 수 있습니다` }
  }
  if (res.reason === 'rate_limited') {
    return { ok: false, message: '호출 한도를 넘었습니다. 잠시 뒤 다시 시도해 주세요' }
  }
  if (res.reason === 'bad_response') {
    return { ok: false, message: '서비스 키가 승인되지 않았거나 잘못됐습니다 (응답 모양이 다릅니다)' }
  }
  return { ok: false, message: `나라장터 오류: ${res.detail || res.reason}` }
}
