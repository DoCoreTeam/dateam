import 'server-only'

// 영수증 판독 모델을 지금 키로 부를 수 있는지 확인하는 서버 자리
//
// 판정 규칙은 ocr-model-check.ts (시험으로 잰다). 키는 판독과 같은 자리(ocr.ts ocrKeyChoice)에서 고르고,
// 실제 호출과 같은 키 순서(gemini-call.ts geminiCallKeyOrder)로 묻는다. 한 키가 모델 없음이면 다음 키로 묻는 것도 호출과 같다.
// 확인 호출도 공통 관문(beginGuardedCall)을 지나 예산 예약, 분당 한도, 원장 한 줄을 판독과 똑같이 탄다.
// 결과는 system_settings 한 칸에 시각, 모델, 키 묶음 식별자(키 id 들의 해시 앞 8 글자)와 함께 남겨 5분 동안 인스턴스 사이에 나눈다.
// 저장 확인도 같은 칸에 적는다, 그래야 저장 직후 카드와 다른 인스턴스가 같은 답을 본다.
//
// 보안 (LOOP.md 7절)
//   ① 새 데이터를 저장하나: 예, system_settings 의 기존 표에 칸 하나. 키 본문과 응답 본문은 안 들어간다
//   ② 새 창구를 여나: 이 모듈은 아니다, 부르는 서버 액션이 requireAdmin 을 먼저 한다
//   ③ 밖에서 온 값을 다루나: 공급자 응답, 판정에만 쓰고 싣지 않는다

import { createAdminClient } from '@/lib/supabase/server'
import { beginGuardedCall } from '@/lib/ai/guarded-call'
import { serverAiLedger } from '@/lib/ai/ledger'
import { BudgetDeniedError } from '@/lib/ai/budget'
import { geminiCallKeyOrder } from '@/lib/ai/gemini-call'
import type { KeyPoolEntry } from '@/lib/ai/key-pool'
import { sendGeminiGenerate } from '@/lib/ai-chat/providers/gemini'
import { ocrKeyChoice } from './ocr.ts'
import { pickExpenseOcrModel, type OcrModelCheck, type OcrModelHealth } from './ocr-model.ts'
import {
  OCR_MODEL_CHECK_PROMPT, OCR_MODEL_CHECK_SETTING, OCR_MODEL_CHECK_TTL_MS, checkModelAcrossKeys, decideOcrModelHealth,
  isFreshCheckRecord, parseCheckRecord, poolIdOf, probeOcrModel, rememberBounded, takeFreshCheckSlot, type OcrModelCheckRecord,
} from './ocr-model-check.ts'

/** 확인 결과 기억 (인스턴스 메모리, 상한 OCR_MODEL_CHECK_CACHE_MAX). 기억 키에 키 식별자가 든다 */
const modelCheckCache = new Map<string, { at: number; value: OcrModelCheck }>()

const CHECK_SURFACE = 'expense/receipt-ocr-check'

/** 관리자별 새로 확인한 시각 (분당 상한, takeFreshCheckSlot) */
const freshCheckLog = new Map<string, number[]>()

/**
 * 확인 호출 한 번. 판독 호출과 같은 공통 관문(beginGuardedCall)을 지난다: 예산 예약과 분당 한도를 묻고 원장에 한 줄 남긴다.
 * 예산에 걸리면 부르지 않고 busy 다. 원장에는 키도 응답 본문도 안 들어간다
 */
async function guardedProbe(apiKey: string, model: string, actorId: string | null): Promise<OcrModelCheck> {
  let gate
  try {
    gate = await beginGuardedCall(OCR_MODEL_CHECK_PROMPT, {
      surface: CHECK_SURFACE, purpose: '영수증 판독 모델 확인', actorId,
      providerId: 'gemini', modelName: model,
    }, serverAiLedger())
  } catch (e) {
    if (e instanceof BudgetDeniedError) return { state: 'busy', status: null }
    console.error('[expense/ocr] 확인 호출 관문 실패:', e instanceof Error ? e.message : 'unknown')
    return { state: 'unchecked', status: null }
  }
  let value: OcrModelCheck = { state: 'unchecked', status: null }
  try {
    value = await probeOcrModel((m, body, signal) => sendGeminiGenerate(apiKey, m, body, signal), model)
    return value
  } finally {
    // 원장의 끝은 어떤 길로 나가든 한 번 적는다
    await gate.done({
      ok: value.state === 'ok',
      error: value.state === 'ok' ? null : `${value.state}${value.status ? ` ${value.status}` : ''}`,
    }).catch(() => {})
  }
}

/** 판독과 같은 키 순서. 키가 없으면 null */
async function checkKeys(): Promise<{ entries: KeyPoolEntry[]; poolId: string } | null> {
  const choice = await ocrKeyChoice()
  if (!choice.apiKey) return null
  const entries = await geminiCallKeyOrder(choice.apiKey)
  return { entries, poolId: poolIdOf(entries.map((e) => e.id)) }
}

/**
 * 판독과 같은 키 순서로 그 모델을 짧게 불러 본다 (한 키에 없으면 다음 키). 키는 밖으로 안 나간다.
 * fresh 면 기억을 건너뛰고 새로 부른 뒤 기억을 갈아 끼운다 (저장할 때)
 */
export async function checkOcrModelWithStoredKey(
  model: string,
  opts: { fresh?: boolean; actorId?: string | null } = {},
): Promise<OcrModelCheck> {
  const name = model.trim()
  const keys = await checkKeys()
  if (!keys) return { state: 'unchecked', status: null }
  const cacheKey = `${keys.poolId}:${name}`
  const hit = modelCheckCache.get(cacheKey)
  // 분당 상한을 넘긴 새로 확인은 기억을 쓴다 (기억이 없으면 그때만 부른다)
  const fresh = opts.fresh === true && takeFreshCheckSlot(freshCheckLog, opts.actorId ?? null)
  if (!fresh && hit && Date.now() - hit.at < OCR_MODEL_CHECK_TTL_MS) return hit.value
  if (opts.fresh === true && !fresh) return checkFromSharedRecord(name, keys.poolId)
  const value = await checkModelAcrossKeys(keys.entries, name, (entry, m) => guardedProbe(entry.apiKey, m, opts.actorId ?? null))
  rememberBounded(modelCheckCache, cacheKey, { at: Date.now(), value })
  return value
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SettingsClient = any

/**
 * 분당 상한을 넘긴 저장 확인: 호출하지 않고 공유 기록을 다시 쓴다. 기록이 없거나 다른 모델 것이면 「확인 못 함」
 * (저장은 막지 않고 확인 못 했다는 경고만 남는다)
 */
async function checkFromSharedRecord(model: string, poolId: string): Promise<OcrModelCheck> {
  try {
    const rec = await readCheckRecord(createAdminClient() as SettingsClient)
    if (!rec || !isFreshCheckRecord(rec, model, poolId)) return { state: 'unchecked', status: null }
    const h = rec.health
    if (h.state === 'ok') return { state: 'ok', status: 200 }
    if (h.state === 'down') return { state: 'gone', status: h.status }
    if (h.state === 'keyRejected') return { state: 'keyRejected', status: null }
    return { state: 'unchecked', status: null }
  } catch {
    return { state: 'unchecked', status: null }
  }
}

async function readCheckRecord(db: SettingsClient): Promise<OcrModelCheckRecord | null> {
  const { data, error } = await db.from('system_settings').select('value').eq('key', OCR_MODEL_CHECK_SETTING).maybeSingle()
  if (error) return null
  return parseCheckRecord((data as { value?: unknown } | null)?.value ?? null)
}

async function writeCheckRecord(db: SettingsClient, rec: OcrModelCheckRecord): Promise<void> {
  const { error } = await db.from('system_settings')
    .upsert({ key: OCR_MODEL_CHECK_SETTING, value: JSON.stringify(rec) }, { onConflict: 'key' })
  if (error) console.error('[expense/ocr] 확인 기록 저장 실패:', error.message)
}

/**
 * 판독 설정 모델을 판독과 같은 키 순서로 부를 수 있는지 본다. 결과는 system_settings 에 시각, 모델, 키 식별자와 함께 남겨
 * 5분 동안 인스턴스 사이에 나눈다. 못 읽어도 화면을 죽이지 않는다, 그때는 unchecked
 */
export async function readOcrModelHealth(
  meta: Readonly<Record<string, unknown>>,
  opts: { actorId?: string | null; fresh?: boolean } = {},
): Promise<OcrModelHealth> {
  const model = pickExpenseOcrModel(meta)
  try {
    const keys = await checkKeys()
    if (!keys) return { state: 'unchecked', model }
    const keyId = keys.poolId
    const db = createAdminClient() as SettingsClient
    // fresh(저장 직후)는 남은 기록을 안 믿고 다시 정해 갈아 끼운다. 모델 확인은 방금 저장 확인이 남긴 기억을 쓴다
    const stored = opts.fresh ? null : await readCheckRecord(db)
    if (stored && isFreshCheckRecord(stored, model, keyId)) return stored.health
    const health = await decideOcrModelHealth(model, (m) => checkOcrModelWithStoredKey(m, { actorId: opts.actorId }))
    await writeCheckRecord(db, { model, keyId, at: Date.now(), health })
    return health
  } catch (e) {
    console.error('[expense/ocr] 판독 모델 확인 실패:', e instanceof Error ? e.message : 'unknown')
    return { state: 'unchecked', model }
  }
}
