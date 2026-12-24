import 'server-only'

// 영수증 OCR 서비스 (DARA 명세 4절 이식, P0191 I03)
//
// 같은 원본(sha256)은 사용자별 캐시에서 바로 돌려주고 AI 를 안 부른다.
// 캐시가 없으면 teamda 공통 호출기(callGeminiJson)로 Gemini 에 원본을 그대로 넘긴다.
//   키는 resolveProviderKey('gemini') 한 자리에서만 고른다 (판을 보는 자리, 직접 읽으면 개발 판이 운영 키를 집는다)
//   모델은 관리자 설정의 영수증 판독 모델(META expense_ocr_model), 비었으면 공통 모델(META gemini_model) 을 따른다 (ocr-model.ts), 못 쓰는 모델이면 공통 호출기가 판독 전용 사슬(lite 먼저)로 대체한다
//   PDF 는 Gemini 가 그대로 읽으므로 PNG 로 바꾸지 않는다 (DARA 는 PyMuPDF 로 렌더링했음)
// 원본은 회사 드라이브에 두고(storage.ts) 캐시에는 파일 id 만 남긴다.
//
// 보안 (LOOP.md 7절)
//   ① 새 데이터를 저장하나 — 예, expense_ocr_cache 에. 읽기는 부르는 쪽이 준 RLS 클라이언트로 본인 행만 본다
//      쓰기는 서비스롤로만 한다 (P0191 I09a). 336 에서 authenticated 의 쓰기 권한을 거뒀다:
//      사용자가 PostgREST 로 drive_file_id 를 남의 드라이브 파일 id 로 바꾸면 이미지 창구로 그 파일을 읽을 수 있었다.
//      사람 확인은 창구(app/api/expense/scan/route.ts)가 먼저 한다: getUser 로 본인을 확인하고 canOpen canWrite 를 통과한 뒤에만
//      여기로 오고, user_id 는 그 확인된 userId 하나로 박는다. 남이 준 값으로 user_id 를 정하지 않는다
//   ② 새 창구를 여나 — 아니다, 창구는 I05 에서 연다
//   ③ 밖에서 온 값을 다루나 — 예, 업로드 원본. 형식과 크기를 먼저 본다, 모델 응답은 ocr-parse 에서 형을 바로잡는다
//   서비스롤은 관리자 설정의 모델 이름 읽기와 위 캐시 쓰기에만 쓴다 (lib/meeting/ask-run.ts 와 같은 방식)

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { callGeminiJson, GeminiCallError } from '@/lib/ai/gemini-call'
import { DEFAULT_GEMINI_MODEL } from '@/lib/ai/gemini-model'
import { OCR_FALLBACK_MODELS, pickExpenseOcrModel } from './ocr-model.ts'
import { messageFor, resolveProviderKey } from '@/lib/ai/provider-key-source'
import { BudgetDeniedError } from '@/lib/ai/budget'
import { saveReceiptImage } from './storage.ts'
import { EXPENSE_OCR_MSG } from '@/lib/terms/expense'
import {
  fromCachedJson, isEmptyReceipt, ocrFailureMessage, parseReceiptJson, toCacheJson,
  RECEIPT_PARSE_ERROR, type ParsedReceipt, type ReceiptOcr,
} from './ocr-parse.ts'

export type { ReceiptOcr } from './ocr-parse.ts'

/** 사람에게 그대로 보여도 되는 말. 이 밖의 오류는 부르는 쪽이 일반 문구로 바꾼다 (내부 구조를 싣지 않는다) */
export class ExpenseUserError extends Error {
  /**
   * AI 한도에 걸려 안 보낸 것이면 그 사유와 풀리는 시각. 화면이 분당 한도를 기다렸다 다시 보내는 데 쓴다 (I04f)
   * 한도 판정 자체는 lib/ai/budget.ts 가 하고 여기는 옮기기만 한다
   */
  readonly budget: { reason: 'daily' | 'per_minute' | 'disabled'; retryAtIso: string } | null

  constructor(message: string, budget: ExpenseUserError['budget'] = null) {
    super(message)
    this.budget = budget
    this.name = 'ExpenseUserError'
  }
}

/** 받는 형식. DARA 는 png jpg pdf 를 받았다, 휴대폰 사진(webp heic)도 Gemini 가 읽는다 */
export const RECEIPT_MIME_OK: readonly string[] = [
  'image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
]
/** 한 장 상한. Gemini 인라인 요청 상한(20MB) 안쪽으로 둔다 */
export const RECEIPT_MAX_BYTES = 15 * 1024 * 1024

const OCR_FEATURE = 'expense/receipt-ocr'
const OCR_MAX_OUTPUT_TOKENS = 2048
const OCR_TIMEOUT_MS = 60_000
const OCR_OVERALL_TIMEOUT_MS = 110_000
const CACHE_TABLE = 'expense_ocr_cache'

/** DARA 명세 4.2 Gemini 프롬프트 원문, 뜻은 바꾸지 않는다 (기존 데이터와 판정이 같아야 한다). 전각 대시 둘만 쉼표로 바꿨다(용어집 가드) */
export const RECEIPT_OCR_PROMPT = `영수증 이미지에서 정확하게 데이터를 추출하여 JSON만 반환하세요 (설명 없이).

반환 형식:
{
  "use_date": "YYYY.MM.DD.HH:mm:ss",
  "vendor_name": "업체명",
  "business_number": "000-00-00000",
  "total_amount": 숫자,
  "vat": 숫자 또는 null,
  "service_charge": 숫자 또는 null,
  "card_type": "법인카드" 또는 "개인카드",
  "card_number": "카드번호 (마스킹 그대로)",
  "transport_from": "출발지 또는 null",
  "transport_to": "목적지 또는 null"
}

규칙:
- use_date: **카드 결제가 승인된 일시**를 YYYY.MM.DD.HH:mm:ss 형식으로 (6개 숫자 필드 모두 필수)
  [어느 시각인가, 가장 중요] 영수증에 시각이 여러 개면 아래 순서로 **결제 시각**을 고른다.
    1순위: 카드/결제 정보 바로 옆이나 아래에 적힌 시각
           (예: 'Mastercard ****7225' 밑의 '26. 2. 2. AM 11:01' → 이것을 쓴다)
    2순위: '승인일시', '거래일시', '결제일시'로 명시된 시각
    3순위: 위가 없을 때만 영수증 상단/머리말의 발행 일시
  [날짜도 결제 기준] 날짜가 여러 개면 '승인일자'(카드 결제일)를 쓴다. 승차일·투숙일·이용일이 아니다.
    예: KTX 영수증에 '2026년 2월 10일(화) 서울 06:03 → 부산 08:49'(승차)와
        '승인일자 20260209'(결제)가 있으면 → 2026.02.09 를 쓴다. 미리 예매하면 둘이 다르다.
  [쓰면 안 되는 시각] 탑승·승차·하차·출발·도착·이용 시작/종료, 주문, 입실/퇴실 시각은 결제 시각이 아니다.
    예: 택시 영수증의 '여정 세부 사항'에 적힌 출발 AM 10:19 / 도착 AM 11:01 → 쓰지 않는다.
    단 결제 시각을 전혀 찾을 수 없으면 그때만 가장 늦은 시각을 쓴다.
  [AM/PM 규칙] 12시간제는 24시간제로 변환한다. AM 12:xx → 00:xx, PM 12:xx → 12:xx,
    그 외 PM은 +12 (예: 'AM 11:01' → 11:01, 'PM 7:30' → 19:30).
  [초 규칙] 영수증에 초(ss)가 있으면 반드시 포함. HH:mm만 있으면 HH:mm:00. 시간 자체가 없으면 00:00:00.
  올바른 예시: 2026.01.14.10:30:42 / 2026.01.14.10:30:00 / 2026.01.14.00:00:00
  잘못된 예시: 2026.01.14.10:30 (초 없음, 반드시 :00 붙일 것)
  [연도 규칙] 영수증에 연도가 2자리(YY)로 표기된 경우 반드시 앞에 '20'을 붙여 4자리로 변환할 것.
  예: '26. 2. 13' → 2026.02.13, '25.12.01' → 2025.12.01
  날짜 구분자가 '. ' 또는 '/' 또는 '-' 이어도 동일하게 처리.
- total_amount: 최종 결제 금액 (숫자만, 쉼표 제거)
- vat: 영수증에 명시된 경우만 숫자, 없으면 null
- service_charge: 영수증에 '봉사료'(또는 '서비스료', 'Service Charge') 항목이 있으면 그 숫자,
  항목 자체가 없으면 null. 0원으로 표기돼 있으면 0.
- business_number: 없으면 빈 문자열 ""
- card_type: 반드시 아래 순서대로 판단. 먼저 해당하는 조건이 있으면 즉시 결정하고 이후 조건은 보지 않음.
  [중요] "법인" 키워드가 가맹점명·업체명·사업자번호·상호에 포함돼도 카드 종류와 무관함. 카드 관련 텍스트에서만 판단할 것.
  조건1(개인): 카드 소지자·카드 소유자·결제자 관련 텍스트에 "본인", "개인", "PERSONAL" → "개인카드"
  조건2(개인): "결제 카드" 또는 "사용 카드" 항목에 통신사 브랜드 포함
               (LGU+, LG U+, LG유플러스, SKT, SK텔레콤, KT, 통신할인, T-money, 제로페이, 네이버페이, 카카오페이) → "개인카드"
  조건3(법인): "결제 카드" 또는 "카드 구분" 항목에 "법인카드", "법인", "CORPORATE", "CORP", "BUSINESS" 명시 → "법인카드"
  조건4(법인): 카드번호(숫자-****)가 보이고 첫 자리가 9 (예: 9461-****, 9404-****) → "법인카드"
  조건5(기본): 위 조건 모두 해당 없음 → "개인카드"
- card_number: 영수증에 표시된 카드번호 그대로 추출 (예: "9461-****-****-1234"). 마스킹(*) 포함해서 그대로. 없으면 빈 문자열 ""
- transport_from: 택시·KTX·버스·지하철·항공 등 교통 영수증에서 출발지 추출, 없으면 null
- transport_to: 교통 영수증에서 목적지 추출, 없으면 null
- JSON만 반환, 다른 텍스트 금지`

export interface ScanReceiptInput {
  /** 로그인한 사람의 RLS 클라이언트. 캐시 읽기에 쓴다 (쓰기는 서비스롤, userId 로 박는다) */
  db: SupabaseClient
  /** 창구가 getUser 로 확인한 본인 id. 캐시 쓰기의 user_id 는 이 값만 쓴다 */
  userId: string
  userName: string
  fileName: string
  mimeType: string
  bytes: Buffer
  /**
   * 다시 읽기. 저장된 판독(캐시)을 건너뛰고 AI 를 다시 부른 뒤 그 결과로 본인 캐시 행을 덮는다.
   * 덮는 행은 user_id = userId 인 것뿐이다, 권한(canWrite)은 창구가 먼저 본다
   */
  fresh?: boolean
}

export type ScanReceiptResult = ReceiptOcr & { cached: boolean; driveFileId: string | null }

interface CacheRow {
  ocr_json: unknown
  drive_file_id: string | null
}

export function imageHashOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function assertReceiptFile(input: ScanReceiptInput): void {
  if (!input.bytes || input.bytes.length === 0) throw new ExpenseUserError('빈 파일입니다. 영수증 파일을 다시 골라 주세요.')
  if (input.bytes.length > RECEIPT_MAX_BYTES) {
    throw new ExpenseUserError(`${input.fileName} 은(는) 너무 큽니다. 15MB 이하로 줄여 주세요.`)
  }
  if (!RECEIPT_MIME_OK.includes(input.mimeType)) {
    throw new ExpenseUserError(`${input.fileName} 은(는) 읽을 수 없는 형식입니다. PNG, JPG, WEBP, HEIC, PDF 로 올려 주세요.`)
  }
}

async function readCache(db: SupabaseClient, userId: string, imageHash: string): Promise<CacheRow | null> {
  const { data, error } = await db
    .from(CACHE_TABLE)
    .select('ocr_json, drive_file_id')
    .eq('user_id', userId)
    .eq('image_hash', imageHash)
    .maybeSingle()
  // 캐시를 못 읽는다고 OCR 을 막지 않는다, 사실만 남긴다
  if (error) {
    console.error('[expense/ocr] 캐시 읽기 실패:', error.message)
    return null
  }
  return (data as CacheRow | null) ?? null
}

/** 관리자 설정의 모델 이름 (키는 읽지 않는다) */
async function configuredModel(): Promise<string> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = createAdminClient() as any
    const { data } = await admin.from('org_content').select('value').eq('key', 'META').single()
    const meta = (data?.value as Record<string, unknown>) ?? {}
    return pickExpenseOcrModel(meta)
  } catch {
    return DEFAULT_GEMINI_MODEL
  }
}

/** AI 실패를 사용자가 읽을 말로 (API 내부 문구를 싣지 않는다) */
function friendlyAiError(e: unknown): ExpenseUserError {
  if (e instanceof BudgetDeniedError) return new ExpenseUserError(e.userMessage, { reason: e.reason, retryAtIso: e.retryAtIso })
  if (e instanceof GeminiCallError) {
    // 이미지 자체 오류(bad_input)와 차단(blocked)은 공통 호출기가 모델을 돌리지 않고 바로 끝낸 것이다
    return new ExpenseUserError(ocrFailureMessage(e.reason, e.blockReason))
  }
  console.error('[expense/ocr] 예상 못 한 실패:', e)
  return new ExpenseUserError('영수증을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 판독 키를 고르는 한 자리. 판독 호출과 모델 확인 호출이 이것 하나로 고른다 (둘이 다른 키를 보면 확인이 거짓말한다)
 */
export function ocrKeyChoice(): ReturnType<typeof resolveProviderKey> {
  return resolveProviderKey('gemini')
}

async function runOcr(input: ScanReceiptInput): Promise<ParsedReceipt> {
  const choice = await ocrKeyChoice()
  if (!choice.apiKey) {
    throw new ExpenseUserError(messageFor(choice) ?? 'AI 키가 없어 영수증을 읽을 수 없습니다. 관리자 설정의 AI 키를 확인해 주세요.')
  }
  const model = await configuredModel()
  let raw: unknown
  try {
    const res = await callGeminiJson({
      prompt: RECEIPT_OCR_PROMPT,
      parts: [
        { text: RECEIPT_OCR_PROMPT },
        { inlineData: { mimeType: input.mimeType, data: input.bytes.toString('base64') } },
      ],
      apiKey: choice.apiKey,
      model,
      feature: OCR_FEATURE,
      actorId: input.userId,
      temperature: 0,
      maxOutputTokens: OCR_MAX_OUTPUT_TOKENS,
      timeoutMs: OCR_TIMEOUT_MS,
      overallTimeoutMs: OCR_OVERALL_TIMEOUT_MS,
      // 분당 한도는 기다리면 풀린다 (DARA 와 같다). 이 창구는 시간 상한이 넉넉해 켠다
      waitOnMinuteQuota: true,
      // 설정 모델이 안 되면 빠른 lite 부터 (공통 예비 3.6-flash 등은 그 뒤)
      fallbackModels: OCR_FALLBACK_MODELS,
    })
    raw = res.value
  } catch (e) {
    throw friendlyAiError(e)
  }
  let parsed: ParsedReceipt
  try {
    parsed = parseReceiptJson(raw)
  } catch (e) {
    // ocr-parse 가 던지는 것은 RECEIPT_PARSE_ERROR 한 가지, 사람에게 보일 말이다
    throw new ExpenseUserError(e instanceof Error && e.message ? e.message : RECEIPT_PARSE_ERROR)
  }
  // 빈 판독은 실패다, 던지므로 캐시에 들어가지 않는다 (들어가면 다시 올려도 영영 빈 칸)
  if (isEmptyReceipt(parsed)) throw new ExpenseUserError(EXPENSE_OCR_MSG.empty)
  return parsed
}

/** 캐시 쓰기 전용 서비스롤 클라이언트. 사람 확인은 창구가 이미 했다 (머리 주석 ①) */
function cacheWriter(): SupabaseClient {
  return createAdminClient() as unknown as SupabaseClient
}

/**
 * 판독 결과를 본인 캐시 행에 쓴다. user_id 는 창구가 확인한 userId 하나뿐이다 (머리 주석 ①).
 * overwrite 가 아니면 같은 원본이 동시에 들어와도 먼저 쓴 ocr_json 을 지킨다 (명세 1.4 UPSERT 규칙).
 * overwrite(다시 읽기, 빈 캐시 고치기)면 ocr_json 을 덮되 drive_file_id 는 싣지 않아 그대로 둔다
 */
async function writeCache(input: ScanReceiptInput, imageHash: string, value: ParsedReceipt, overwrite: boolean): Promise<void> {
  const { error } = await cacheWriter().from(CACHE_TABLE).upsert(
    {
      user_id: input.userId,
      image_hash: imageHash,
      original_filename: input.fileName,
      mime_type: input.mimeType,
      ocr_json: toCacheJson(value),
    },
    { onConflict: 'user_id,image_hash', ignoreDuplicates: !overwrite },
  )
  if (error) console.error('[expense/ocr] 캐시 저장 실패:', error.message)
}

/** 원본을 드라이브에 올리고 캐시 행의 빈 파일 id 를 채운다. 실패해도 OCR 결과는 돌려준다 */
async function ensureDriveCopy(input: ScanReceiptInput, imageHash: string): Promise<string | null> {
  const saved = await saveReceiptImage({
    userName: input.userName, fileName: input.fileName, mimeType: input.mimeType, bytes: input.bytes,
  })
  if (!saved.fileId) {
    console.warn(`[expense/ocr] 원본 보관 못 함(${saved.reason ?? 'unknown'}): ${imageHash}`)
    return null
  }
  const { error } = await cacheWriter()
    .from(CACHE_TABLE)
    .update({ drive_file_id: saved.fileId })
    .eq('user_id', input.userId)
    .eq('image_hash', imageHash)
    .is('drive_file_id', null)
  if (error) console.error('[expense/ocr] 파일 id 기록 실패:', error.message)
  return saved.fileId
}

/** 저장된 판독을 되살린다. 못 읽거나 빈 판독이면 null, 그때는 다시 읽는다 */
function safeCached(raw: unknown): ParsedReceipt | null {
  try {
    const value = fromCachedJson(raw)
    return isEmptyReceipt(value) ? null : value
  } catch {
    return null
  }
}

/** 영수증 한 장을 읽는다 (명세 4절) */
export async function scanReceipt(input: ScanReceiptInput): Promise<ScanReceiptResult> {
  assertReceiptFile(input)
  const imageHash = imageHashOf(input.bytes)

  // 다시 읽기여도 캐시를 읽는다, 드라이브 원본 id 를 다시 쓰려고 (같은 파일을 또 올리지 않는다)
  const hit = await readCache(input.db, input.userId, imageHash)
  const cachedValue = hit ? safeCached(hit.ocr_json) : null
  if (hit && cachedValue && !input.fresh) {
    // 옮겨 온 옛 캐시는 원본이 드라이브에 없다, 같은 파일을 다시 올렸으면 이번에 채운다
    const driveFileId = hit.drive_file_id ?? (await ensureDriveCopy(input, imageHash))
    return { ...cachedValue, imageHash, cached: true, driveFileId }
  }

  const value = await runOcr(input)
  // 다시 읽기거나 저장된 판독이 비었으면(예전에 빈 결과가 들어간 행) 덮는다, 아니면 먼저 쓴 값을 지킨다
  await writeCache(input, imageHash, value, Boolean(hit))

  const driveFileId = hit?.drive_file_id ?? (await ensureDriveCopy(input, imageHash))
  return { ...value, imageHash, cached: false, driveFileId }
}
