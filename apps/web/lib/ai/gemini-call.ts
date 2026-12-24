// Gemini generateContent 공통 호출기 (SSOT) — 타임아웃·재시도·모델 폴백·JSON 복구를 한 곳에 둔다.
//
// 왜 생겼나(v0.7.571): 27개 파일이 각자 `fetch(...generateContent)`를 조립하고 있었고
// **타임아웃이 0곳**이었다. 모델이 매달리면 요청이 영원히 안 끝나고, 화면은 "분석 중…"에
// 고정된다(실측: 회의노트 요약 33초 / 추출 84초 동안 아무 피드백 없음 — 사용자 눈에는 정지와 같다).
// 재시도도 폴백도 없어서 429·503 한 번이면 그대로 실패했다.
//
// 설계 원칙
//  1. **조용히 실패하지 않는다** — 모든 실패는 원인(reason)과 사용자가 읽을 말(userMessage)을 갖는다.
//  2. **재시도로 안 풀리는 실패는 재시도하지 않는다** — 인증 오류·JSON 미지원 모델은 즉시 다음 단계로.
//     "다시 시도해 주세요"라고 해놓고 100% 또 실패하는 안내를 만들지 않는다.
//  3. **전체 데드라인이 있다** — 모델 3개 × 재시도가 곱해져 몇 분씩 매달리는 일을 막는다.

import {
  DEFAULT_GEMINI_MODEL,
  describeModelIssue,
  isWellFormedModelName,
  resolveGeminiModelChain,
} from './gemini-model.ts'
import { JsonRecoverError, recoverJson } from './json-recover.ts'
import { NO_THINKING, generationFor } from './output-limit.ts'
import type { AiCapability } from '@ax/ai-core'
import { beginGuardedCall, type AiLedger } from './guarded-call.ts'
import { serverAiLedger } from './ledger.ts'
import { serverKnownNames } from './known-names.ts'
import { callFallbackJson, FALLBACK_MODELS } from './fallback-text.ts'
import { orderKeys, type KeyPoolEntry, type KeyOutcome } from './key-pool.ts'
import { metaEntry } from './key-store-core.ts'

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

/** 한 번의 호출이 매달릴 수 있는 최대 시간. 실측 15~25초라 여유를 둔 값. */
export const GEMINI_CALL_TIMEOUT_MS = 60_000
/** 모델 폴백·재시도를 전부 합친 상한. 이걸 넘기면 더 시도하지 않고 실패로 끝낸다. */
export const GEMINI_OVERALL_TIMEOUT_MS = 120_000
/** 일시적 실패(429/5xx/네트워크)에 대한 모델당 재시도 횟수. */
const MAX_RETRIES_PER_MODEL = 2

/**
 * 기본 출력 상한. "생략하지 말라"는 정제 계약 때문에 응답이 길어질 수 있어 넉넉히 잡는다.
 * 상한에 닿으면 JSON이 중간에서 끊겨 파싱이 실패하므로, 상한 자체가 곧 무손실의 전제다.
 */
export const GEMINI_MAX_OUTPUT_TOKENS = 32_768

export type GeminiFailureReason =
  | 'timeout'
  | 'bad_input'
  | 'blocked'
  | 'auth'
  | 'quota'
  | 'no_model'
  | 'bad_json'
  | 'truncated'
  | 'network'
  | 'server'

export class GeminiCallError extends Error {
  readonly reason: GeminiFailureReason
  /** 화면에 그대로 띄울 수 있는 말 — 원인 + 다음에 무엇을 하면 되는지. */
  readonly userMessage: string
  /** 어떤 모델로 무엇을 시도했는지(로그·디버깅용). */
  readonly attempts: string[]
  /** 차단(blocked)이면 공급자가 준 사유 코드(SAFETY, PROHIBITED_CONTENT 등). 부르는 쪽이 자기 말로 옮긴다 */
  readonly blockReason: string | null

  constructor(reason: GeminiFailureReason, userMessage: string, attempts: string[], blockReason: string | null = null) {
    super(`${reason}: ${userMessage}`)
    this.name = 'GeminiCallError'
    this.reason = reason
    this.userMessage = userMessage
    this.attempts = attempts
    this.blockReason = blockReason
  }
}

export interface GeminiUsage {
  prompt: number
  output: number
  total: number
}

export interface GeminiJsonResult {
  /** 복구까지 마친 파싱 결과. */
  value: unknown
  usage: GeminiUsage
  /** 실제로 응답을 준 모델(설정 모델과 다를 수 있다). */
  model: string
  /** 설정 모델이 아닌 모델로 처리했으면 그 이유. 화면이 사용자에게 알릴 수 있게 한다. */
  fallbackNotice: string | null
}

/**
 * 멀티모달 입력 한 조각. 텍스트이거나 base64 바이너리(이미지·PDF)다.
 *
 * 왜 여기 있나(v0.7.678): GPU 통합입력이 PDF·이미지를 AI에 넘겨야 해서 공용부를 못 쓰고
 * 자기 fetch 를 따로 갖고 있었다. 그 경로에만 재시도·모델 폴백·타임아웃이 없어
 * 무료 티어 한도(모델당 하루 20회) 하나에 기능이 통째로 죽었다 — 실측 2026-09-02.
 */
export interface GeminiPart {
  text?: string
  inlineData?: { data: string; mimeType: string }
}

/** 텍스트 그대로가 필요한 호출(JSON 파싱 없음)의 결과. */
export interface GeminiTextResult {
  text: string
  usage: GeminiUsage
  model: string
  fallbackNotice: string | null
}

/** 이 요청이 바이너리(이미지·PDF)를 싣고 있는가 — 텍스트 전용 폴백 공급자로 보낼 수 없다. */
function hasBinaryPart(parts: GeminiPart[] | undefined): boolean {
  return Boolean(parts?.some((p) => p.inlineData))
}

export interface CallGeminiJsonOptions {
  prompt: string
  apiKey: string
  /** 어드민이 고른 모델(org_content META). 못 쓰는 모델이면 자동으로 대체된다. */
  model?: string | null
  temperature?: number
  timeoutMs?: number
  overallTimeoutMs?: number
  /** 출력 토큰 상한. 길게 답해야 하는 기능은 올린다. */
  maxOutputTokens?: number
  /** 로그 라벨(기능 이름). */
  feature?: string
  /**
   * 이 호출이 하는 일(능력 여덟 중 하나).
   *
   * 주면 출력 상한과 생각 예산이 능력별 값에서 온다 — 안 주면 예전처럼 32,768 이고
   * 생각만 꺼진다. 상한은 «최대»가 아니라 «쓸 만큼»이어야 하는데, 넉넉하면 모델이
   * 넉넉하게 답한다.
   */
  capability?: AiCapability
  /**
   * 이 호출의 주인 — 눌러서 시작한 사람의 id.
   *
   * 실측 2026-09-20: 원장 50,243건이 전부 이 칸이 비어 있었다. 기록이 고장난 것이 아니라
   * **넘길 칸이 없었다** — 공통 호출기가 사람을 안 받으니 부르는 쪽이 알아도 버려졌다.
   * 한도를 넘긴 쪽을 찾으려면 이 칸이 있어야 한다.
   *
   * 배경 작업은 null 이고, 그때는 `feature` 이름이 주인을 대신한다.
   * 어느 자리가 어느 쪽인지는 `lib/ai/actor.ts` 등재부가 갖고 있다.
   */
  actorId?: string | null
  /**
   * 두 번째 공급자 키(Groq). 주면 **Gemini 사슬이 전부 실패한 뒤에만** 시도한다.
   *
   * 왜 옵션인가: 모든 기능이 자동으로 다른 공급자로 새어 나가면 안 된다.
   * 어디로 무엇이 가는지는 호출부가 알고 정해야 한다(추가 전용, M-4).
   */
  fallbackApiKey?: string

  /**
   * 이 공급자에 등록된 키 여러 개. 주면 한도·인증으로 막힌 키를 건너뛰고 **같은 모델을
   * 다음 키로** 이어 부른다.
   *
   * 안 주면 `ai_provider_keys` 에서 직접 읽고, 그것도 안 되면(표가 없거나 서버 밖이면)
   * `apiKey` 하나로 지금과 똑같이 돈다. **키가 하나일 때의 호출 횟수는 전과 같다.**
   *
   * `apiKey` 는 언제나 첫 번째로 시도한다. 부르는 쪽이 특정 키를 지목한 것을
   * 표가 덮어쓰면, 「이 키로 시험해 보기」 같은 자리가 엉뚱한 키를 두드리게 된다.
   */
  keys?: GeminiKeyPool

  /**
   * 멀티모달 입력. 주면 `prompt` 대신 이 parts 를 보낸다.
   * `prompt` 는 그대로 받는다 — 폴백 공급자·로그가 쓸 텍스트가 필요하기 때문이다.
   *
   * 바이너리(이미지·PDF)가 섞이면 **폴백 공급자로는 나가지 않는다**(텍스트 전용이라
   * 보내 봐야 그림을 못 본다). 그 사실은 attempts 에 남긴다 — 조용히 건너뛰지 않는다.
   */
  parts?: GeminiPart[]

  /**
   * 주면 스트리밍(`:streamGenerateContent`)으로 부르고 토큰이 도착할 때마다 호출한다.
   *
   * 재시도·모델 교체가 일어나면 **같은 자리부터 다시 흘러온다**(응답을 이어붙일 수 없다).
   * 받는 쪽은 누적 버퍼를 굴리는 표시용으로만 쓰고, 확정값은 반환값에서 읽는다.
   */
  onDelta?: (delta: string) => void

  /**
   * 모델을 갈아타거나 재시도할 때 알려준다. 화면이 "다른 모델로 다시 시도합니다"라고
   * 말할 수 있게 하기 위한 것 — 사용자가 멈춘 줄 알고 새로고침하는 것을 막는다.
   */
  onAttempt?: (info: { model: string; attempt: number; reason: GeminiFailureReason | null }) => void

  /**
   * 공급자가 «분당» 한도라고 밝힌 429 에서 한 번 기다렸다 같은 모델로 다시 부른다.
   *
   * 기본은 끔, 예전처럼 곧바로 다음 모델로 간다. 60초 상한 창구(관리자 처방 등)가
   * 기다리다 함수 시간 초과로 죽으면 사용자는 아무 말도 못 듣기 때문이다.
   * 켜도 기다린 뒤 데드라인이 한 번 부를 만큼(PER_MINUTE_WAIT_CALL_RESERVE_MS) 남을 때만 기다린다.
   * 지금은 영수증 판독(lib/expense/ocr.ts)만 켠다.
   */
  waitOnMinuteQuota?: boolean
  /**
   * 설정 모델 뒤에 붙일 예비 모델 목록. 안 주면 공통 예비(GEMINI_MODEL_FALLBACKS)다.
   * 지금은 영수증 판독만 준다 (빠른 lite 를 앞에 둔다, lib/expense/ocr-model.ts)
   */
  fallbackModels?: readonly string[]
}

/** `callGeminiText` 전용 옵션. JSON 형식을 요구할지 호출부가 정한다. */
export interface CallGeminiTextOptions extends CallGeminiJsonOptions {
  /** true 면 `responseMimeType: application/json` 을 요구한다. 기본 false(산문 허용). */
  responseJson?: boolean
}

interface RawCallOutcome {
  /** needs-thinking: 생각을 끌 수 없는 모델이라 생각을 켜고 다시 불러야 한다 */
  kind: 'ok' | 'retryable' | 'model-dead' | 'fatal' | 'needs-thinking'
  text?: string
  usage?: GeminiUsage
  reason?: GeminiFailureReason
  detail: string
  /** 429 가 분당 한도라고 밝혔는가 (일일 한도면 기다려도 안 풀린다) */
  perMinute?: boolean
  /** 429 본문의 RetryInfo.retryDelay (ms) */
  retryAfterMs?: number | null
  /** blocked 일 때 공급자의 사유 코드 */
  blockReason?: string
  /** model-dead 일 때 모델 자체가 없거나 이 용도를 지원하지 않는다고 확인됐나 (요청 쪽 400 이 아니다) */
  modelGone?: boolean
  /** model-dead 일 때 응답이 모델 이름 자체가 틀렸다고 했나 (키를 바꿔도 같다) */
  nameInvalid?: boolean
  /** 서버가 HTTP 오류 상태로 답했을 때 그 값. 빈 응답이나 네트워크 오류는 없다 */
  httpStatus?: number
}

/*
  400 본문으로 가르는 두 경우 (DARA ocr_service.py 와 같은 판정).

  ① 생각 전용 모델: 생각 예산 0 을 거절한다("only works in thinking mode").
     모델이 죽은 것이 아니라 설정이 안 맞는 것이라, 버리지 않고 생각을 켜고 다시 부른다.
  ② 입력 자체가 깨졌다(이미지 PDF 를 못 연다): 모델을 바꿔도 같은 파일이 같이 거절된다.
     다음 모델로 넘기면 같은 실패를 모델 수만큼 되풀이하고, 끝에 엉뚱하게 「서버 응답 없음」이라 말한다.
*/
const THINKING_REQUIRED_RE = /only works in thinking mode|thinking (?:can ?not|cannot) be disabled|budget 0 is invalid/i
// unsupported mime type 은 여기 없다: 모델마다 받는 형식이 달라 예전처럼 그 모델만 버리고 다음 모델로 간다
/*
  모델 자체가 없거나 이 호출 방식을 지원하지 않는다는 Gemini 본문.
  실제 응답 예: 「models/gemini-1.0-pro is not found for API version v1beta, or is not supported
  for generateContent」, 「Gemini 1.0 Pro Vision has been deprecated on July 12, 2024」.
  이것만 모델 죽음 기억에 남긴다. 그 밖의 400(스키마 거부, JSON 모드 미지원, 입력 과다)은 요청 쪽 문제라
  이번 호출에서만 다음 모델로 가고 기억하지 않는다. 한 창구의 요청 탓에 다른 창구의 모델까지 빠지면 안 된다
*/
const MODEL_GONE_RE = /is not found for API version|is not supported for (?:generateContent|streamGenerateContent)|has been deprecated|is no longer (?:available|supported)/i

/**
 * 이 400 본문이 **부른 그 모델**이 없거나 지원이 끝났다는 뜻인가.
 *
 * 문구만 보면 안 된다. 「has been deprecated」는 요청 필드나 기능의 폐지 안내에도 나온다.
 * 그래서 본문에 그 모델 이름(`models/<이름>` 또는 부른 모델 id)이 함께 있을 때만 모델 없음으로 본다.
 * 이름 뒤에 글자가 더 붙은 다른 모델(`-lite` 등)은 같은 모델로 치지 않는다.
 */
export function isModelGoneMessage(message: string, model: string): boolean {
  if (!model || !MODEL_GONE_RE.test(message)) return false
  const id = model.replace(/^models\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\w.-])(?:models/)?${id}(?![\\w.-])`, 'i').test(message)
}
const BAD_INPUT_RE = /unable to process input (?:image|file)|provided image is not valid|image is not valid|invalid (?:image|pdf)|document has no pages|unable to process (?:the )?(?:pdf|document|file|image)|could not (?:decode|process) (?:the )?(?:image|file)/i

/*
  응답이 비어 있는 이유가 «차단»인 끝맺음은 둘로 가른다.
  ① 즉시 끝냄: 입력 자체 차단(promptFeedback.blockReason)과 아래 셋. 내용이 금지 대상이라 어느 모델도 같이 막는다
  ② 다음 모델로: SAFETY RECITATION IMAGE_SAFETY 등. 모델마다 판정이 달라 다음 모델이나 보조 공급자가 답하기도 한다,
     사슬 끝까지 다 막혔을 때만 blocked 로 끝낸다
  응답 글이 있으면 끝맺음보다 글을 먼저 본다 (예전 동작)
*/
const HARD_BLOCK_FINISH: ReadonlySet<string> = new Set(['PROHIBITED_CONTENT', 'SPII', 'BLOCKLIST'])
const SOFT_BLOCK_FINISH: ReadonlySet<string> = new Set(['SAFETY', 'RECITATION', 'IMAGE_SAFETY'])

/** 생각을 켜고 다시 부를 때 출력 상한에 더하는 몫. 생각 토큰도 상한을 깎아 먹는다 */
export const THINKING_RETRY_EXTRA_TOKENS = 8_192
/** 분당 한도 429 에서 RetryInfo 가 없을 때 기다리는 시간 */
export const PER_MINUTE_WAIT_DEFAULT_MS = 15_000
/** 분당 한도 429 에서 기다리는 최대 시간. 이보다 길게 말하면 한 번 기다리기로는 안 풀린다고 본다 */
export const PER_MINUTE_WAIT_MAX_MS = 30_000
/** 분당 한도로 기다린 뒤 데드라인까지 이만큼은 남아야 기다린다. 영수증 한 장 판독이 보통 이 안에 끝난다 */
export const PER_MINUTE_WAIT_CALL_RESERVE_MS = 30_000

interface ApiErrorBody {
  error?: {
    message?: string
    details?: { '@type'?: string; retryDelay?: string; violations?: { quotaId?: string }[] }[]
  }
}

async function readErrorBody(res: Response): Promise<ApiErrorBody> {
  const j = (await res.json().catch(() => null)) as ApiErrorBody | null
  return j ?? {}
}

/** "37s" "0.5s" → ms. 못 읽으면 null */
function parseRetryDelay(s: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)s$/.exec((s ?? '').trim())
  return m ? Math.round(Number(m[1]) * 1000) : null
}

/** 429 본문에서 분당 한도인지와 기다릴 시간을 읽는다 */
function readQuotaInfo(body: ApiErrorBody): { perMinute: boolean; retryAfterMs: number | null } {
  const details = body.error?.details ?? []
  const ids = details.flatMap((d) => (d.violations ?? []).map((v) => v.quotaId ?? ''))
  const perMinute = ids.some((id) => /PerMinute/i.test(id)) && !ids.some((id) => /PerDay/i.test(id))
  const retry = details.find((d) => typeof d.retryDelay === 'string')
  return { perMinute, retryAfterMs: parseRetryDelay(retry?.retryDelay) }
}

type ResponsePart = { text?: string; thought?: boolean }

/** 응답 조각을 전부 잇는다. 생각 조각(thought)은 답이 아니라 뺀다 */
function joinParts(parts: ResponsePart[] | undefined): string {
  return (parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
}

/** 응답 글이 비었을 때의 판정. 차단이면 즉시 끝낼지 다음 모델로 갈지 가르고, 아니면 예전처럼 재시도 */
function judgeEmptyReply(model: string, promptBlock: string | undefined, finishReason: string | null | undefined): RawCallOutcome {
  const hard = promptBlock || (finishReason && HARD_BLOCK_FINISH.has(finishReason) ? finishReason : null)
  if (hard) return { kind: 'fatal', reason: 'blocked', blockReason: hard, detail: `${model}: 차단(${hard})` }
  if (finishReason && SOFT_BLOCK_FINISH.has(finishReason)) {
    return { kind: 'retryable', reason: 'blocked', blockReason: finishReason, detail: `${model}: 차단(${finishReason}), 다음 모델로` }
  }
  return { kind: 'retryable', reason: 'server', detail: `${model}: 응답이 비어 있음` }
}

/**
 * 키 여러 개를 쓰는 배선. 고르는 규칙은 `key-pool.ts`, 표는 `key-store.ts` 가 맡는다.
 * 여기서는 «다음 것을 달라»와 «이렇게 끝났다»만 안다.
 */
export interface GeminiKeyPool {
  entries: KeyPoolEntry[]
  /** 호출 결말을 표에 적는다. 없으면 적지 않는다(시험·임시 키) */
  record?: (entry: KeyPoolEntry, outcome: KeyOutcome, errorMessage?: string) => Promise<void> | void
}

/**
 * 부르는 쪽이 준 키를 맨 앞에 두고 나머지를 잇는다.
 *
 * 같은 키가 표에도 있으면 **표의 줄을 쓴다** — 그래야 결말이 그 줄에 적힌다.
 * 표에 없으면 META 모양의 임시 줄로 감싼다(적을 데가 없다는 사실이 값에 드러난다).
 */
function mergeKeys(apiKey: string, rows: readonly KeyPoolEntry[]): KeyPoolEntry[] {
  const mine = rows.find((r) => r.apiKey === apiKey)
  return [mine ?? metaEntry('gemini', apiKey), ...rows.filter((r) => r.apiKey !== apiKey)]
}

/**
 * 쓸 키 목록. 주입이 없으면 표에서 읽되, 못 읽으면 조용히 지금 키 하나로 돈다.
 *
 * **여기서 던지지 않는다.** 키 저장소가 없다는 이유로 AI 호출이 멈추면
 * 고친 것보다 망가뜨린 것이 크다. 시험 환경에서는 `key-store` 가 server-only 라
 * 애초에 불러지지 않고, 그 경로도 이 catch 로 들어와 한 개짜리 목록이 된다.
 */
async function resolveKeys(apiKey: string, given: GeminiKeyPool | undefined): Promise<GeminiKeyPool> {
  if (given) return { entries: mergeKeys(apiKey, given.entries), record: given.record }
  try {
    const store = await import('./key-store.ts')
    const rows = await store.readKeyPool('gemini')
    return { entries: mergeKeys(apiKey, orderKeys(rows, Date.now())), record: store.recordKeyOutcome }
  } catch {
    return { entries: [metaEntry('gemini', apiKey)] }
  }
}

/**
 * 호출이 키를 쓰는 순서 그대로 (부르는 쪽이 준 키가 맨 앞, 그다음 표의 순서). 모델 확인 호출이 실제 호출과
 * 같은 키 순서로 묻게 내준다 (lib/expense/ocr-model-health.ts). 키 본문이 든다, 서버 안에서만 쓴다
 */
export async function geminiCallKeyOrder(apiKey: string): Promise<KeyPoolEntry[]> {
  return (await resolveKeys(apiKey, undefined)).entries
}

/**
 * 한도 차단 기억 — 사슬 전체가 429로 끝나면 그 사실을 잠시 기억한다.
 *
 * 왜 필요한가: 무료 티어 한도는 **프로젝트 단위**라 모델을 바꿔도 같이 막힌다.
 * 기억하지 않으면 호출마다 모델 3개 × 재시도 3회 = 9번을 두드리고 백오프까지 기다린 뒤
 * 매번 같은 곳에 도착한다(실측: 대조 30건이면 헛호출 270회 + 백오프만 4분).
 *
 * **폴백 키를 준 호출에서만** 이 기억을 쓴다. 폴백이 없는 호출까지 건너뛰면
 * 그 기능은 갈 곳이 없어져 그냥 실패한다 — 지금보다 나빠진다.
 */
let quotaBlockedUntil = 0
/** 차단 유지 시간. 분당 한도면 곧 풀리고, 일일 한도면 어차피 계속 막힌다 — 그 사이 값. */
export const QUOTA_COOLDOWN_MS = 10 * 60_000

/** 테스트·운영 점검용. 지금 Gemini를 건너뛰는 상태인지. */
export function isQuotaCooling(now = Date.now()): boolean {
  return now < quotaBlockedUntil
}
/** 테스트에서 상태를 초기화한다(모듈 레벨 상태는 테스트 간에 샌다). */
export function resetQuotaCooling(): void {
  quotaBlockedUntil = 0
}

/**
 * 모델 죽음 기억 — 404 같은 「이 모델은 지금 못 쓴다」를 낸 모델을 잠시 사슬에서 뺀다.
 *
 * 왜 필요한가: 사슬의 예비 모델이 판독 때마다 같은 404 와 503 을 냈는데 다음 호출도 그 모델을
 * 처음부터 다시 두드렸다. 재시도와 백오프까지 붙어 호출마다 헛걸음과 기다림이 쌓였다.
 *
 * 한도 차단 기억(위)과 다르다. 그쪽은 **공급자 전체**를 건너뛰고 폴백 키가 있을 때만 쓴다.
 * 이쪽은 **모델 하나**만 빼고, 사슬에 남는 모델이 없으면 원래 사슬로 부른다 —
 * 다 빼 버리면 기능이 갈 곳이 없어져 지금보다 나빠진다. 설정 모델도 같은 규칙을 따른다.
 *
 * 서버 인스턴스 하나의 메모리다. 답을 내면 그 자리에서 기억을 지운다.
 */
const modelRest = new Map<string, { until: number; reason: string }>()
/** 모델별, 호출 주체별로 호출을 통째로 서버 오류(5xx)로 끝낸 연속 횟수. 어느 주체든 답하면 그 모델 것을 다 지운다 */
const serverFailStreak = new Map<string, Map<string, number>>()
/** 죽음 기억 유지 시간. 한도 차단 기억과 같은 크기로 둔다 */
export const MODEL_DEAD_COOLDOWN_MS = 10 * 60_000
/** 서버 오류(503 등)는 일시적일 수 있어 한 번에 빼지 않는다. 한 주체가 연속 이만큼 실패해야 그 주체를 센다 */
export const MODEL_SERVER_FAIL_PER_PRINCIPAL = 2
/**
 * 그렇게 센 주체(사람, 없으면 창구)가 이만큼 모여야 뺀다.
 * 한 사람의 거대 첨부 같은 특정 입력이 모든 사람의 모델을 10분 빼지 못하게 한다
 * (한 주체가 여러 번 실패하고 다른 주체가 한 번 실패한 것으로는 안 채워진다)
 */
export const MODEL_SERVER_FAIL_MIN_PRINCIPALS = 2

/** 이 모델을 지금부터 정해진 시간 동안 사슬에서 뺀다. 사유는 건너뛸 때 attempts 에 보인다 */
export function markModelDead(model: string, reason: string, now: number = Date.now()): void {
  rememberBounded(modelRest, model, { until: now + MODEL_DEAD_COOLDOWN_MS, reason })
}

/**
 * 모델 쉬는 기억의 상한. 모델 이름은 관리자 설정이나 부르는 쪽에서 오므로 이름 수만큼 기억이 자랄 수 있다.
 * 넘치면 가장 오래 넣은 것부터 버린다 (버려진 모델은 다음 호출이 한 번 더 확인할 뿐이다)
 */
export const MODEL_REST_MAX = 256

/** 상한이 있는 기억에 넣는다. 넘치면 가장 먼저 넣은 것부터 버린다 */
export function rememberBounded<V>(map: Map<string, V>, key: string, value: V, max: number = MODEL_REST_MAX): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

/** 시험용: 기억 크기 */
export function modelRestSizes(): { model: number; modelKey: number } {
  return { model: modelRest.size, modelKey: modelKeyRest.size }
}

/**
 * 호출 하나를 서버 오류로 통째로 실패한 사실을 주체별로 센다. 서로 다른 주체
 * `MODEL_SERVER_FAIL_MIN_PRINCIPALS` 곳이 각각 연속 `MODEL_SERVER_FAIL_PER_PRINCIPAL` 번 이상
 * 실패했을 때만 뺀다.
 * 빈 응답과 차단은 여기 오지 않는다 (모델이 없는 것이 아니다)
 *
 * `principal` 은 부른 사람 id, 없으면 창구 이름이다.
 */
export function noteModelServerFailure(
  model: string,
  status: number,
  principal: string,
  now: number = Date.now(),
): boolean {
  const counts = new Map(serverFailStreak.get(model) ?? [])
  counts.set(principal, (counts.get(principal) ?? 0) + 1)
  const reached = [...counts.values()].filter((n) => n >= MODEL_SERVER_FAIL_PER_PRINCIPAL).length
  if (reached < MODEL_SERVER_FAIL_MIN_PRINCIPALS) {
    serverFailStreak.set(model, counts)
    return false
  }
  serverFailStreak.delete(model)
  markModelDead(
    model,
    `서버 오류 HTTP ${status}, 호출 주체 ${reached}곳이 각각 연속 ${MODEL_SERVER_FAIL_PER_PRINCIPAL}회 이상`,
    now,
  )
  return true
}

/** 답했다 = 살아 있다. 쉬는 기억과 연속 실패 수를 지운다 (답한 키의 모델 없음 기억도) */
function reviveModel(model: string, keyId?: string): void {
  modelRest.delete(model)
  serverFailStreak.delete(model)
  if (keyId !== undefined) modelKeyRest.delete(modelKeyId(model, keyId))
}

/** 지금 이 모델을 건너뛰는 중이면 그 사유, 아니면 null. 시간이 지났으면 기억을 지운다 */
export function modelRestReason(model: string, now: number = Date.now()): string | null {
  const rest = modelRest.get(model)
  if (!rest) return null
  if (now < rest.until) return rest.reason
  modelRest.delete(model)
  return null
}

/** 사슬에서 쉬는 모델을 뺀다. 남는 것이 없으면 원래 사슬을 그대로 쓴다 */
export function liveModelChain(
  chain: readonly string[],
  now: number = Date.now(),
): { chain: string[]; skipped: { model: string; reason: string }[] } {
  const skipped = chain.flatMap((model) => {
    const reason = modelRestReason(model, now)
    return reason === null ? [] : [{ model, reason }]
  })
  if (skipped.length === 0 || skipped.length === chain.length) return { chain: [...chain], skipped: [] }
  const out = new Set(skipped.map((s) => s.model))
  return { chain: chain.filter((m) => !out.has(m)), skipped }
}

/** 테스트에서 상태를 초기화한다(모듈 레벨 상태는 테스트 간에 샌다). */
export function resetModelDeath(): void {
  modelRest.clear()
  serverFailStreak.clear()
  modelKeyRest.clear()
}

/*
  **(모델, 키) 단위 모델 없음 기억.** 실측 2026-12-24: gemini-2.5-flash 가 유료키와 ai team 키로는 200,
  기본과 pickup ai 키로는 404 「no longer available to new users」였다. 404 는 모델이 아니라 그 키(프로젝트)의 사정이다.
  예전에는 첫 키의 404 로 모델을 통째로 10분 뺐고, 관리자가 고른 모델이 되는 키가 있는데도 예비 모델로 돌았다.
  그래서 404 를 받으면 그 (모델, 키)만 기억하고 같은 모델을 그 모델이 있는 다음 키로 한 번 더 부른다.
  모든 키에서 없을 때만 모델을 통째로 뺀다 (키가 하나면 예전과 똑같다)
*/
const modelKeyRest = new Map<string, number>()
const modelKeyId = (model: string, keyId: string): string => `${model}\u0000${keyId}`

/** 이 모델이 이 키로는 없다고 기억한다 (MODEL_DEAD_COOLDOWN_MS 동안) */
export function markModelDeadForKey(model: string, keyId: string, now: number = Date.now()): void {
  rememberBounded(modelKeyRest, modelKeyId(model, keyId), now + MODEL_DEAD_COOLDOWN_MS)
}

/** 이 키로는 이 모델이 없다고 기억 중인가 */
export function isModelDeadForKey(model: string, keyId: string, now: number = Date.now()): boolean {
  const k = modelKeyId(model, keyId)
  const until = modelKeyRest.get(k)
  if (until === undefined) return false
  if (now < until) return true
  modelKeyRest.delete(k)
  return false
}

/** 모델 이름 자체가 틀렸다는 응답 (키를 바꿔도 같다) */
const INVALID_MODEL_NAME_RE = /invalid (?:model|resource) name|malformed|unexpected model name format/i

/**
 * 모델 없음(404)에서 같은 모델을 다음 키로 옮길까.
 * 이름 형식이 틀렸거나 응답이 이름이 틀렸다고 하면 안 옮긴다, 그리고 한 모델당 (키 수 - 1) 번까지만 옮긴다
 */
export function shouldRotateOnGone(model: string, nameInvalid: boolean, rotations: number, keyCount: number): boolean {
  if (!isWellFormedModelName(model) || nameInvalid) return false
  return rotations < keyCount - 1
}

/** 응답 문구가 모델 이름 자체가 틀렸다고 하나 */
export function isInvalidModelNameMessage(message: string): boolean {
  return INVALID_MODEL_NAME_RE.test(message)
}

/** from 부터 그 모델이 없다고 기억되지 않은 첫 키의 자리, 없으면 -1 */
export function nextKeyForModel(entries: readonly { id: string }[], model: string, from: number, now: number = Date.now()): number {
  for (let i = from; i < entries.length; i++) if (!isModelDeadForKey(model, entries[i].id, now)) return i
  return -1
}

/** 시험이 원장을 엿본다. 운영 경로에서는 부르지 않는다 */
let chainLedgerOverride: AiLedger | null = null
export function setChainLedgerForTest(ledger: AiLedger | null): void {
  chainLedgerOverride = ledger
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

interface CallOnceExtras {
  /** 멀티모달 parts. 없으면 prompt 한 조각으로 보낸다. */
  parts?: GeminiPart[]
  /** JSON 형식을 요구할지. */
  json: boolean
  /** 주면 스트리밍으로 부른다. */
  onDelta?: (delta: string) => void
  /** 능력별 생성 설정(출력 상한·생각 예산). 안 주면 생각은 끈다 */
  generation?: Record<string, unknown>
}

/**
 * SSE(`alt=sse`) 본문을 읽어 텍스트를 모은다.
 *
 * 청크가 반쪽으로 잘려 오는 것은 정상이라 버퍼에 이어 붙여 줄 단위로만 해석한다.
 * 마지막 청크가 usage·finishReason 를 들고 오므로 매번 덮어써 최신을 남긴다.
 */
async function readSseStream(
  res: Response,
  onDelta: (delta: string) => void
): Promise<{ text: string; usage: GeminiUsage; finishReason: string | null; promptBlock: string | undefined }> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let full = ''
  let usage: GeminiUsage = { prompt: 0, output: 0, total: 0 }
  let finishReason: string | null = null
  let promptBlock: string | undefined

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const payload = t.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      let j: {
        candidates?: { content?: { parts?: ResponsePart[] }; finishReason?: string }[]
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
        promptFeedback?: { blockReason?: string }
      }
      try { j = JSON.parse(payload) } catch { continue }   // 부분 라인 — 다음 청크에서 완성된다
      if (j?.promptFeedback?.blockReason) promptBlock = j.promptFeedback.blockReason
      const delta = joinParts(j?.candidates?.[0]?.content?.parts)
      if (delta) { full += delta; onDelta(delta) }
      if (j?.candidates?.[0]?.finishReason) finishReason = j.candidates[0].finishReason!
      if (j?.usageMetadata) {
        usage = {
          prompt: j.usageMetadata.promptTokenCount ?? 0,
          output: j.usageMetadata.candidatesTokenCount ?? 0,
          total: j.usageMetadata.totalTokenCount ?? 0,
        }
      }
    }
  }
  return { text: full, usage, finishReason, promptBlock }
}

/** 한 모델에 한 번 호출한다. 성공/재시도가능/모델폐기/치명 중 하나로 분류해 돌려준다. */
async function callOnce(
  model: string,
  prompt: string,
  apiKey: string,
  temperature: number,
  timeoutMs: number,
  maxOutputTokens: number,
  extras: CallOnceExtras = { json: true }
): Promise<RawCallOutcome> {
  const streaming = Boolean(extras.onDelta)
  const endpoint = streaming
    ? `${GEMINI_API_BASE}/models/${model}:streamGenerateContent?alt=sse`
    : `${GEMINI_API_BASE}/models/${model}:generateContent`
  const parts: GeminiPart[] = extras.parts && extras.parts.length > 0
    ? extras.parts
    : [{ text: prompt }]

  let res: Response
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          ...(extras.json ? { responseMimeType: 'application/json' } : {}),
          temperature,
          maxOutputTokens,
          /*
            생각 예산은 **끄는 것이 기본**이다. 끄는 자리가 한 곳뿐이었고(daily/flow-reason)
            나머지는 전부 벤더 기본값으로 생각했다 — 생각 토큰은 답에 안 보이면서 값은
            그대로 나간다. 켜야 하는 능력은 lib/ai/output-limit.ts 의 THINKING_ON 에 적고,
            그 값이 extras.generation 으로 여기 내려온다.
          */
          ...(extras.generation ?? { thinkingConfig: NO_THINKING }),
        },
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const aborted = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return {
      kind: 'retryable',
      reason: aborted ? 'timeout' : 'network',
      detail: aborted ? `${model}: ${timeoutMs}ms 초과` : `${model}: 네트워크 오류(${(e as Error).message})`,
    }
  }

  // 인증 실패는 재시도해도 절대 안 풀린다 — 즉시 중단하고 원인을 그대로 말한다.
  if (res.status === 401 || res.status === 403) {
    return { kind: 'fatal', reason: 'auth', detail: `${model}: 인증 실패(HTTP ${res.status})` }
  }
  // 400 은 본문을 보고 가른다 (THINKING_REQUIRED_RE BAD_INPUT_RE 위 주석)
  if (res.status === 400) {
    const message = (await readErrorBody(res)).error?.message ?? ''
    if (THINKING_REQUIRED_RE.test(message)) {
      return { kind: 'needs-thinking', detail: `${model}: 생각 전용 모델(HTTP 400)` }
    }
    if (hasBinaryPart(extras.parts) && BAD_INPUT_RE.test(message)) {
      return { kind: 'fatal', reason: 'bad_input', detail: `${model}: 입력 파일을 못 읽음(HTTP 400)` }
    }
    return { kind: 'model-dead', modelGone: isModelGoneMessage(message, model), detail: `${model}: 사용 불가(HTTP 400)` }
  }
  // 모델이 없거나 이 용도로 못 쓴다 → 이 모델은 버리고 다음 모델로.
  if (res.status === 404) {
    const message = (await readErrorBody(res)).error?.message ?? ''
    return {
      kind: 'model-dead', modelGone: true, nameInvalid: isInvalidModelNameMessage(message),
      detail: `${model}: 사용 불가(HTTP ${res.status})`,
    }
  }
  if (res.status === 429) {
    const quota = readQuotaInfo(await readErrorBody(res))
    return {
      kind: 'retryable', reason: 'quota', ...quota,
      detail: `${model}: 호출 한도 초과(HTTP 429${quota.perMinute ? ', 분당' : ''})`,
    }
  }
  if (!res.ok) {
    return { kind: 'retryable', reason: 'server', httpStatus: res.status, detail: `${model}: 서버 오류(HTTP ${res.status})` }
  }

  // ── 스트리밍 경로 — 토큰이 오는 대로 흘려보내고, 끝나면 같은 규칙으로 판정한다.
  if (streaming) {
    if (!res.body) return { kind: 'retryable', reason: 'server', detail: `${model}: 스트림 본문 없음` }
    let acc: { text: string; usage: GeminiUsage; finishReason: string | null; promptBlock: string | undefined }
    try {
      acc = await readSseStream(res, extras.onDelta!)
    } catch (e) {
      const aborted = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return {
        kind: 'retryable',
        reason: aborted ? 'timeout' : 'network',
        detail: aborted ? `${model}: 스트림 ${timeoutMs}ms 초과` : `${model}: 스트림 중단(${(e as Error).message})`,
      }
    }
    if (!acc.text) return judgeEmptyReply(model, acc.promptBlock, acc.finishReason)
    if (acc.finishReason === 'MAX_TOKENS') {
      return { kind: 'fatal', reason: 'truncated', detail: `${model}: 출력 상한(${maxOutputTokens} 토큰)에서 잘림` }
    }
    return { kind: 'ok', text: acc.text, usage: acc.usage, detail: `${model}: ok(스트림)` }
  }

  const json = (await res.json().catch(() => null)) as {
    candidates?: { content?: { parts?: ResponsePart[] }; finishReason?: string }[]
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
    promptFeedback?: { blockReason?: string }
  } | null

  // 조각이 여럿으로 오는 모델이 있다, 첫 조각만 읽으면 JSON 이 중간에서 끊긴다
  const text = joinParts(json?.candidates?.[0]?.content?.parts)
  // 글이 있으면 끝맺음보다 글을 먼저 본다. 비었을 때만 차단인지 가른다
  if (!text) return judgeEmptyReply(model, json?.promptFeedback?.blockReason, json?.candidates?.[0]?.finishReason)

  // 출력 상한에서 잘리면 JSON이 중간에서 끊긴다. 조용히 "파싱 실패"로 뭉뚱그리지 않고
  // 잘렸다는 사실을 그대로 올린다 — 원인이 모델이 아니라 길이이기 때문이다.
  if (json?.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
    return { kind: 'fatal', reason: 'truncated', detail: `${model}: 출력 상한(${maxOutputTokens} 토큰)에서 잘림` }
  }

  return {
    kind: 'ok',
    text,
    usage: {
      prompt: json?.usageMetadata?.promptTokenCount ?? 0,
      output: json?.usageMetadata?.candidatesTokenCount ?? 0,
      total: json?.usageMetadata?.totalTokenCount ?? 0,
    },
    detail: `${model}: ok`,
  }
}


/**
 * 실패 원인 → 사용자가 읽을 문장. **한 곳에서만 만든다.**
 *
 * 왜(실측 v0.7.680): 데드라인 초과와 사슬 소진이 각자 문장을 갖고 있었다.
 * 한도를 다 쓴 날 전체 예산이 먼저 끝나면 화면이 「본문이 길면 시간이 더 걸릴 수 있어요」라고
 * 말했다 — 사용자는 본문을 줄이려 든다. 실제 원인은 한도였다.
 * 그래서 **그때까지 본 마지막 원인**을 문장의 근거로 삼는다.
 */
function hintFor(reason: GeminiFailureReason): string {
  // 두괄식 — 첫 구절은 «상태 · 원인» 키워드, 설명과 다음 행동은 뒤에 (표준 #164).
  if (reason === 'bad_json') {
    return `AI 응답 형식 오류 · 설정 모델이 JSON을 내지 않음 — 관리자 설정의 AI 모델을 '${DEFAULT_GEMINI_MODEL}' 같은 Gemini 계열로 바꿔 주세요(Gemma 계열은 이 기능을 지원하지 않습니다).`
  }
  if (reason === 'quota') {
    return 'AI 한도 초과 · 오늘 사용량 소진 — 관리자 설정에서 다른 AI 모델로 바꾸면 이어서 쓸 수 있어요. 그대로 두면 내일 다시 됩니다.'
  }
  if (reason === 'timeout') {
    return 'AI 응답 지연 · 제한 시간 초과 — 본문이 길면 더 걸릴 수 있어요. 잠시 후 다시 시도해 주세요.'
  }
  // 폴백 공급자 키가 거부된 경우가 여기로 온다. 기다려도 안 풀리므로 「잠시 후」라고 하지 않는다
  if (reason === 'auth') {
    return 'AI 인증 실패 · 키가 거부됨 — 관리자 설정에서 공급자 키를 다시 등록해 주세요.'
  }
  if (reason === 'bad_input') {
    return '파일을 읽을 수 없습니다. AI 가 이 파일을 열지 못했습니다. 파일이 깨지지 않았는지 보고 다시 올려 주세요.'
  }
  if (reason === 'blocked') {
    // 다른 모델과 보조 공급자까지 다 막혔거나 금지 내용이라 바로 끝난 것이다, 모델을 바꾸라고 하지 않는다
    return 'AI 가 응답을 막았습니다. 공급자의 안전 기준에 걸렸습니다. 내용을 바꿔 다시 시도해 주세요.'
  }
  return 'AI 연결 실패 · 서버 응답 없음 — 잠시 후 다시 시도해 주세요.'
}

/** 사슬을 즉시 끝내는 실패(fatal)의 말. 재시도도 모델 교체도 소용없는 것들이다 */
function fatalMessage(reason: GeminiFailureReason | undefined): string {
  if (reason === 'truncated') return '내용이 길어 AI 응답이 중간에서 끊겼습니다. 나눠서 다시 시도해 주세요.'
  if (reason === 'bad_input' || reason === 'blocked') return hintFor(reason)
  return 'Gemini API 키가 거부됐습니다. 관리자 설정에서 키를 다시 등록해 주세요.'
}

/** 사슬 실행 결과 — accept 가 만든 값과 원문 텍스트를 함께 준다. */
interface ChainResult {
  value: unknown
  text: string
  usage: GeminiUsage
  model: string
  fallbackNotice: string | null
}

/**
 * 설정 모델 → 폴백 모델 순으로 시도하는 공통 사슬. 일시적 실패는 지수 백오프로 재시도한다.
 *
 * `accept` 가 던지면 그 모델은 **형식을 못 맞춘 것**으로 보고 재시도 없이 다음 모델로 간다
 * (같은 모델에 또 물어야 같은 답이 온다).
 */
/**
 * 사슬을 관문으로 감싼다.
 *
 * ## 왜 사슬 바깥에서 한 번만 가리나
 *
 * 사슬은 모델을 넷까지 두드리고 공급자까지 바꾼다. 시도마다 가리면 같은 이름이
 * 시도마다 다른 번호를 받고, 되돌리기가 시도별로 흩어진다. 한 번 가려 두고
 * 그 글자를 사슬 전체가 쓰면 **어느 모델이 답해도 같은 글자가 돌아온다.**
 *
 * ## 기록은 사슬 한 판에 한 줄
 *
 * 시도마다 한 줄씩 적으면 원장이 사슬 내부 사정으로 가득 찬다. 무엇을 보냈고
 * 무엇이 돌아왔는지가 한 판이므로 한 줄로 적고, 시도 내역은 실패 때 그 줄에 담는다.
 */
async function runGeminiChain(
  opts: CallGeminiJsonOptions,
  cfg: { json: boolean; accept: ((text: string) => unknown) | null }
): Promise<ChainResult> {
  const textParts = (opts.parts ?? []).map((p) => p.text ?? '')
  const gate = await beginGuardedCall(
    [opts.prompt, ...textParts],
    {
      surface: opts.feature ?? 'gemini',
      purpose: cfg.json ? 'json_call' : 'text_call',
      actorId: opts.actorId ?? null,
      providerId: 'gemini', modelName: opts.model ?? null,
      media: hasBinaryPart(opts.parts) ? 'image' : 'text',
      knownNames: await serverKnownNames(),
    },
    chainLedgerOverride ?? serverAiLedger(),
    binaryBytes(opts.parts),
  )
  /*
    원장에는 **실제로 답한 모델**을 적는다. 시작할 때 받은 이름은 설정 모델이라
    예비 모델이 답해도 설정 모델로 적혔다. 실패면 마지막으로 시도한 모델이 남는다
  */
  const used: ChainTrace = { model: opts.model ?? null, provider: 'gemini' }

  // 흘려보내는 자리는 **모인 글자**로 되돌린다 — 조각 경계에 걸린 자리표를 안 내보낸다
  let acc = ''
  let shown = 0
  const outerOnDelta = opts.onDelta
  const onDelta = outerOnDelta
    ? (d: string) => {
        acc += d
        const safe = gate.unmaskStreaming(acc)
        if (safe.length > shown) { outerOnDelta(safe.slice(shown)); shown = safe.length }
      }
    : undefined

  const maskedParts = opts.parts?.map((part, i) =>
    ('text' in part && part.text !== undefined ? { ...part, text: gate.parts[i + 1] } : part))

  try {
    const r = await runGeminiChainInner(
      { ...opts, prompt: gate.parts[0], parts: maskedParts, onDelta },
      { ...cfg, unmask: gate.unmask, trace: used },
    )
    await gate.done({
      ok: true, inputTokens: r.usage.prompt, outputTokens: r.usage.output,
      modelName: r.model, providerId: used.provider,
    })
    return r
  } catch (e) {
    const attempts = e instanceof GeminiCallError ? e.attempts.join(' | ') : ''
    await gate.done({
      ok: false, modelName: used.model, providerId: used.provider,
      error: `${e instanceof Error ? e.message : String(e)}${attempts ? ` [${attempts}]` : ''}`,
    })
    throw e
  }
}

/** 폴백 시도 기록에서 마지막으로 두드린 모델. 기록은 `모델: 결과` 꼴이다 */
function lastFallbackModel(attempts: readonly string[]): string | null {
  for (let i = attempts.length - 1; i >= 0; i--) {
    const hit = FALLBACK_MODELS.find((m) => attempts[i].startsWith(`${m}:`))
    if (hit) return hit
  }
  return null
}

/** 그림이 몇 바이트 나갔나 — base64 는 3바이트를 4글자로 편다 */
function binaryBytes(parts: GeminiPart[] | undefined): number {
  let n = 0
  for (const p of parts ?? []) {
    const data = (p as { inlineData?: { data?: string } }).inlineData?.data
    if (data) n += Math.ceil((data.length * 3) / 4)
  }
  return n
}

/** 사슬이 지금 어느 모델을 두드리는지. 원장의 모델 칸이 여기서 온다 */
interface ChainTrace {
  model: string | null
  provider: string
}

async function runGeminiChainInner(
  opts: CallGeminiJsonOptions,
  cfg: {
    json: boolean
    accept: ((text: string) => unknown) | null
    unmask: (s: string) => string
    trace: ChainTrace
  }
): Promise<ChainResult> {
  const {
    prompt,
    apiKey,
    model: configured,
    temperature = 0.2,
    timeoutMs = GEMINI_CALL_TIMEOUT_MS,
    overallTimeoutMs = GEMINI_OVERALL_TIMEOUT_MS,
    maxOutputTokens: givenMaxOutput,
    capability,
    feature = 'gemini',
    fallbackApiKey,
    keys: givenKeys,
    parts,
    onDelta,
    onAttempt,
    waitOnMinuteQuota = false,
    fallbackModels,
  } = opts

  if (!apiKey) {
    throw new GeminiCallError('auth', 'Gemini API 키가 설정되지 않았습니다. 관리자 설정에서 키를 등록해 주세요.', [])
  }

  /*
    능력을 주면 상한과 생각 예산이 그 능력의 값이고, 부르는 쪽이 직접 준 값은 그대로 이긴다 —
    이미 재어 보고 정한 자리가 있고(daily/flow-reason 300토큰) 표가 덮으면 잰 일이 사라진다.
    능력을 안 주면 예전 상한(32,768)이되 생각만 꺼진다.
  */
  const generation = capability
    ? generationFor(capability, { maxOutputTokens: givenMaxOutput })
    : { maxOutputTokens: givenMaxOutput ?? GEMINI_MAX_OUTPUT_TOKENS, thinkingConfig: NO_THINKING }
  const maxOutputTokens = generation.maxOutputTokens

  const live = liveModelChain(resolveGeminiModelChain(configured, { requireJson: cfg.json, fallbacks: fallbackModels }))
  const chain = live.chain
  const modelIssue = describeModelIssue(configured)
  const attempts: string[] = live.skipped.map((s) => `${s.model}: 쉬는 중(${s.reason})`)
  const deadline = Date.now() + overallTimeoutMs
  let lastReason: GeminiFailureReason = 'server'
  /** 마지막으로 막힌 모델의 차단 사유. 사슬 끝까지 막혔을 때 부르는 쪽에 그대로 준다 */
  let lastBlockReason: string | null = null

  // 폴백 공급자(Groq)는 **텍스트 JSON 전용**이다. 그림을 못 보고, 산문 요청도 다루지 않는다.
  // 갈 수 없다는 사실을 조용히 넘기지 않고 attempts 에 남긴다 — 안 간 이유가 보여야 한다.
  const binary = hasBinaryPart(parts)
  const canFallback = Boolean(fallbackApiKey) && cfg.json && !binary
  if (fallbackApiKey && !canFallback) {
    attempts.push(binary
      ? '폴백 공급자: 이미지·PDF 가 포함돼 건너뜀(텍스트 전용)'
      : '폴백 공급자: JSON 응답 호출이 아니라 건너뜀')
  }

  // 방금 전에 사슬 전체가 한도로 막혔고 갈 곳(폴백)이 있으면, 두드리지 않고 바로 넘어간다.
  const skipGemini = canFallback && isQuotaCooling()
  if (skipGemini) {
    attempts.push('Gemini: 최근 한도 초과가 확인돼 건너뜀')
    /*
      **건너뛴 이유를 그대로 들고 간다.**

      여기서 반복문은 한 바퀴도 안 돈다. 그래서 lastReason 이 초기값 'server' 로 남았고,
      폴백까지 실패하면 화면과 로그가 「서버 응답 없음, 잠시 후 다시 시도해 주세요」라고
      말했다. 실제 원인은 한도였고 사용자가 할 일은 「잠시 후」가 아니라 「내일」이었다.

      더 나쁜 것은 부르는 쪽이다. 발견 루프는 한도일 때만 멈추게 돼 있는데 이름이
      'server' 라 멈추지 않았고, 남은 대조쌍을 끝까지 두드렸다
      (실측 2026-09-20: 그 문구 그대로 23,096건).
    */
    lastReason = 'quota'
  }

  /*
    쓸 키를 정한다. 첫 번째는 언제나 부르는 쪽이 준 키라 **첫 호출은 전과 같다.**
    뒤에 더 있으면 한도·인증으로 막힌 키를 건너뛰고 같은 모델을 그 키로 이어 부른다.
  */
  const pool = await resolveKeys(apiKey, givenKeys)
  let keyIdx = 0
  const currentKey = (): KeyPoolEntry => pool.entries[keyIdx]
  const recordKey = async (outcome: KeyOutcome, detail?: string): Promise<void> => {
    try { await pool.record?.(currentKey(), outcome, detail) } catch { /* 기록이 호출을 막지 않는다 */ }
  }
  /** 다음 키로 넘어간다. 더 없으면 false — 그때가 진짜로 이 공급자가 막힌 순간이다 */
  const advanceKey = (): boolean => {
    if (keyIdx >= pool.entries.length - 1) return false
    keyIdx += 1
    attempts.push(`Gemini: 키 '${pool.entries[keyIdx - 1].label}' 막힘 — '${currentKey().label}' 로 이어 감`)
    return true
  }

  let overall = 0
  /** 분당 한도로 한 번 기다렸는가. 사슬 한 판에 한 번만 기다린다 (두 번째는 분당이 아니라고 본다) */
  let waitedPerMinute = false
  for (const model of skipGemini ? [] : chain) {
    /** 이 모델이 생각을 끌 수 없다고 해서 켜고 부르는 중인가 */
    let thinkingForced = false
    /*
      모델 없음 때문에 이 모델만 다른 키로 옮겼으면, 다음 모델은 옮기기 전 키로 돌아간다 (-1 은 안 옮김).
      다른 모델은 그 키에 있을 수 있고, 무료 키를 먼저 쓰는 순서를 지킨다
    */
    let restoreKeyIdx = -1
    /** 모델 없음으로 이 모델을 다른 키로 옮긴 횟수. 키 수 안에서 한 바퀴만 돈다 */
    let goneRotations = 0
    const liveIdx = nextKeyForModel(pool.entries, model, keyIdx)
    if (liveIdx === -1) {
      attempts.push(`${model}: 남은 키에서 모두 없음(기억)`)
      continue
    }
    if (liveIdx !== keyIdx) {
      restoreKeyIdx = keyIdx
      keyIdx = liveIdx
    }
    for (let attempt = 0; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      if (Date.now() >= deadline) {
        // 예산이 끝났다고 무조건 「시간 초과」라고 하지 않는다 — 그때까지 계속 한도였다면
        //   사용자가 할 일은 「잠시 후 다시」가 아니라 「모델을 바꾸거나 내일」이다.
        const reason: GeminiFailureReason = lastReason === 'quota' ? 'quota' : 'timeout'
        throw new GeminiCallError(reason, hintFor(reason), attempts)
      }

      // 첫 시도는 알리지 않는다 — 정상 동작이지 사건이 아니다.
      if (overall > 0) onAttempt?.({ model, attempt, reason: lastReason })
      overall += 1
      cfg.trace.model = model

      const remaining = Math.max(1_000, Math.min(timeoutMs, deadline - Date.now()))
      // 생각을 켜고 부를 때는 생각 설정을 빼서 모델 기본값을 따르고, 생각 몫만큼 상한을 늘린다
      const out = await callOnce(
        model, prompt, currentKey().apiKey, temperature, remaining,
        thinkingForced ? maxOutputTokens + THINKING_RETRY_EXTRA_TOKENS : maxOutputTokens,
        {
          generation: thinkingForced ? {} : { thinkingConfig: generation.thinkingConfig },
          parts, json: cfg.json, onDelta,
        },
      )
      attempts.push(out.detail)

      if (out.kind === 'needs-thinking') {
        // 모델이 죽은 것이 아니다, 생각을 켜면 답한다. 한 번만 바꿔 부르고 또 거절하면 버린다
        if (thinkingForced) break
        thinkingForced = true
        attempt -= 1
        continue
      }

      if (out.kind === 'fatal') {
        /*
          키가 거부된 것이라면 **모델이 아니라 키를 바꿔야 한다.**
          기다려서 풀릴 일이 아니므로 그 키는 사람이 고칠 때까지 멈춰 두고 다음 키로 간다.
          다음 키가 없을 때만 지금처럼 즉시 끝낸다 — 그때는 정말 고칠 사람이 있어야 한다.
        */
        if (out.reason === 'auth') {
          await recordKey('auth', out.detail)
          if (advanceKey()) { attempt -= 1; continue }
        }
        // 재시도해도, 모델을 바꿔도 결과가 같은 실패다 — 즉시 원인을 그대로 말하고 끝낸다.
        // 파일이 깨졌거나 금지 내용이라 막힌 것도 관리자가 볼 수 있게 남긴다 (키 거부와 잘림은 예전처럼 안 남긴다)
        if (out.reason === 'bad_input' || out.reason === 'blocked') {
          await recordChainFailure(out.reason, fatalMessage(out.reason), { feature, configured, attempts, chain })
        }
        throw new GeminiCallError(
          out.reason ?? 'server',
          fatalMessage(out.reason),
          attempts,
          out.blockReason ?? null,
        )
      }

      if (out.kind === 'model-dead') {
        // 모델이 없다고 확인된 것만 기억한다. 요청 쪽 400 은 이번 호출에서만 다음 모델로 간다
        if (out.modelGone) {
          markModelDeadForKey(model, currentKey().id)
          // 그 모델이 있는 다음 키로 같은 모델을 한 번 더 (사용자가 고른 모델을 존중한다).
          // 이름 자체가 틀린 모델은 어느 키로도 없으므로 돌지 않는다. 한 모델당 키 수 안에서 한 바퀴만
          const next = shouldRotateOnGone(model, out.nameInvalid === true, goneRotations, pool.entries.length)
            ? nextKeyForModel(pool.entries, model, keyIdx + 1)
            : -1
          if (next !== -1) {
            goneRotations += 1
            attempts.push(`Gemini: 키 '${currentKey().label}' 에는 ${model} 이 없음, '${pool.entries[next].label}' 로 같은 모델`)
            if (restoreKeyIdx === -1) restoreKeyIdx = keyIdx
            keyIdx = next
            attempt -= 1
            continue
          }
          // 모든 키에서 없을 때만 모델을 통째로 뺀다
          if (nextKeyForModel(pool.entries, model, 0) === -1) markModelDead(model, out.detail)
        }
        console.warn(`[${feature}] 모델 폴백: ${out.detail}`)
        break // 재시도 무의미 — 다음 모델로
      }

      if (out.kind === 'retryable') {
        lastReason = out.reason ?? 'server'
        // 차단(SAFETY RECITATION 등)은 모델마다 판정이 다르다, 같은 모델에 또 묻지 않고 다음 모델로
        if (out.reason === 'blocked') {
          lastBlockReason = out.blockReason ?? null
          console.warn(`[${feature}] 차단 — 다음 모델로: ${out.detail}`)
          break
        }
        // 한도(429)는 같은 모델을 1~2초 뒤에 다시 두드려도 안 풀린다 —
        //   무료 티어는 **하루** 단위다(실측 quotaId …PerProjectPerModel-FreeTier).
        //   백오프에 3초를 버리는 대신 곧바로 다음 모델로 간다. 모델마다 한도 버킷이 따로다.
        //   (실측 v0.7.680: 이 3초 × 모델 4개 × 단계 4개 때문에 한 요청이 90초까지 늘어
        //    Vercel 함수 상한 60초를 넘길 뻔했다 — 그러면 사용자는 아무 말도 못 듣는다.)
        if (out.reason === 'quota') {
          await recordKey('quota', out.detail)
          /*
            **모델보다 키를 먼저 바꾼다.** 한도는 키(프로젝트)마다 따로 차므로
            다른 키에는 같은 모델의 한도가 남아 있다. 모델부터 바꾸면 같은 키로
            사슬을 다 태운 뒤에야 다음 키에 닿아, 헛호출이 모델 수만큼 곱해진다.
          */
          if (advanceKey()) {
            console.warn(`[${feature}] 한도 — 같은 모델을 다음 키로: ${out.detail}`)
            attempt -= 1
            continue
          }
          /*
            분당 한도는 기다리면 풀린다 (DARA 는 2 5 10 20 초로 네 번 기다렸다).
            일일 한도와 달리 다음 모델로 가 봐야 같은 프로젝트 분당 한도에 또 걸리기 쉽다.
            한 판에 한 번, 데드라인 안에서만 기다린다.
          */
          const wait = Math.min(out.retryAfterMs ?? PER_MINUTE_WAIT_DEFAULT_MS, PER_MINUTE_WAIT_MAX_MS)
          const roomAfterWait = deadline - (Date.now() + wait) >= PER_MINUTE_WAIT_CALL_RESERVE_MS
          if (out.perMinute && waitOnMinuteQuota && !waitedPerMinute && roomAfterWait) {
            waitedPerMinute = true
            attempts.push(`${model}: 분당 한도, ${Math.round(wait / 1000)}초 기다려 다시 부름`)
            console.warn(`[${feature}] 분당 한도 — ${wait}ms 기다려 같은 모델로: ${out.detail}`)
            await sleep(wait)
            attempt -= 1
            continue
          }
          console.warn(`[${feature}] 한도 — 재시도 없이 다음 모델로: ${out.detail}`)
          break
        }
        // 시간 초과도 같은 성질이다 — **같은 모델에 같은 프롬프트를 다시 물으면 또 같은 시간이 든다.**
        //   (실측 v0.7.683: 재시도가 남은 예산을 마저 태워 **폴백 모델에 한 번도 못 갔다**.
        //    견적서 분석 4회 전부 attempts 에 모델이 1종뿐이었다 — 사슬이 있는데 쓰이지 않았다.
        //    「하나가 죽어도 다음이 받는다」가 timeout 경로에서만 무력했던 자리.)
        //   뒤에 더 빠른 모델이 있으므로 백오프를 버리지 말고 곧장 다음 모델로 간다.
        if (out.reason === 'timeout') {
          console.warn(`[${feature}] 시간 초과 — 재시도 없이 다음 모델로: ${out.detail}`)
          break
        }
        console.warn(`[${feature}] 재시도(${attempt + 1}/${MAX_RETRIES_PER_MODEL}): ${out.detail}`)
        if (attempt < MAX_RETRIES_PER_MODEL) {
          await sleep(1_000 * 2 ** attempt)
          continue
        }
        // 진짜 서버 오류(5xx)로 재시도를 다 쓴 것만 센다. 연속 상한에 닿아야 뺀다 (빈 응답은 httpStatus 가 없다)
        if (out.reason === 'server' && out.httpStatus !== undefined) noteModelServerFailure(model, out.httpStatus, opts.actorId ? `actor:${opts.actorId}` : `feature:${feature}`)
        break // 이 모델은 포기 — 다음 모델로
      }

      // ok — 형식 검사(accept)가 있으면 여기서 통과해야 성공이다.
      // 자리표를 **먼저** 되돌린다. 안 그러면 파싱은 통과하는데 값에 자리표가 남는다
      const text = cfg.unmask(out.text ?? '')
      try {
        const value = cfg.accept ? cfg.accept(text) : text
        quotaBlockedUntil = 0   // Gemini 가 답했다 = 한도가 풀렸다
        reviveModel(model, currentKey().id)   // 답했다 = 살아 있다
        await recordKey('ok')   // 이 키가 살아 있다 = 쉬는 시간과 연속 실패 기억을 지운다
        const usedFallback = model !== (configured ?? '').trim()
        return {
          value,
          text,
          usage: out.usage ?? { prompt: 0, output: 0, total: 0 },
          model,
          fallbackNotice: usedFallback
            ? modelIssue ??
              `모델 대체 · 설정 모델 사용 불가 — '${model}'로 처리했어요. 관리자 설정에서 모델을 확인해 주세요.`
            : null,
        }
      } catch (e) {
        // 지시를 무시하고 산문을 낸 모델이다 — 같은 모델로 또 물어봐야 같은 답이 온다.
        lastReason = 'bad_json'
        const sample = e instanceof JsonRecoverError ? e.sample.slice(0, 80) : ''
        console.warn(`[${feature}] ${model}이 JSON을 내지 않아 폴백: ${sample}`)
        attempts.push(`${model}: JSON 형식 아님`)
        break // 다음 모델로
      }
    }
    if (restoreKeyIdx !== -1) keyIdx = restoreKeyIdx
  }

  // ── 여기까지 왔다 = Gemini 사슬의 **모든 모델이 실패**했다.
  // 한도(429)는 모델을 바꿔도 안 풀린다 — 무료 티어 한도가 프로젝트 단위로 걸리기 때문이다
  // (실측 2026-08-27: 3개 모델 전부 429, quotaId …PerProjectPerModel-FreeTier, 값 20).
  // 공급자를 바꾸는 것만이 남은 길이다. 호출부가 키를 준 경우에만 간다.
  /*
    공급자 전체를 건너뛰는 기억은 **키를 다 써 본 뒤에만** 남긴다.
    키 하나가 말랐다고 이 값을 세우면, 멀쩡한 다음 키를 가진 채로 10 분 동안
    Gemini 를 통째로 건너뛴다 — 키를 여러 개 두는 이유가 사라진다.
  */
  const allKeysTried = keyIdx >= pool.entries.length - 1
  if (lastReason === 'quota' && !skipGemini && allKeysTried) {
    quotaBlockedUntil = Date.now() + QUOTA_COOLDOWN_MS
  }

  if (canFallback) {
    const fb = await callFallbackJson({
      prompt, apiKey: fallbackApiKey!, temperature, maxOutputTokens,
      timeoutMs: Math.max(1_000, Math.min(timeoutMs, deadline - Date.now())),
      feature,
    })
    attempts.push(...(fb.ok ? [`${fb.model}: ok(폴백 공급자)`] : fb.attempts))
    // 폴백까지 실패하면 원장에는 마지막으로 시도한 폴백 모델을 적는다. 키가 없어 안 나갔으면 그대로 둔다
    const fbTried = fb.ok ? null : lastFallbackModel(fb.attempts)
    if (fbTried) {
      cfg.trace.model = fbTried
      cfg.trace.provider = 'groq'
    }

    // 폴백도 한도면 그 사실이 최종 이유다 — Gemini 쪽 이유에 가려지지 않게 한다
    if (!fb.ok && (fb.reason === 'quota' || fb.reason === 'auth')) lastReason = fb.reason

    if (fb.ok) {
      cfg.trace.model = fb.model
      cfg.trace.provider = 'groq'
      const fbText = cfg.unmask(fb.text)
      try {
        return {
          value: cfg.accept ? cfg.accept(fbText) : fbText,
          text: fbText,
          usage: fb.usage,
          model: fb.model,
          fallbackNotice:
            `공급자 대체 · Gemini 한도 초과 — 보조 공급자('${fb.model}')로 처리했어요. ` +
            '한도가 풀리면 자동으로 원래 모델로 돌아갑니다.',
        }
      } catch {
        // 폴백도 JSON을 안 냈다 — 원래 실패 원인을 덮지 않고 아래 공통 경로로 내려간다.
        attempts.push(`${fb.model}: JSON 형식 아님(폴백)`)
      }
    }
  }

  const hint = hintFor(lastReason)

  /**
   * 관리자가 읽는 곳에 남긴다 — 여기까지 왔다는 것은 **사슬의 모든 모델이 실패했다**는 뜻이다.
   * 한 모델이 막혀 다음으로 넘어간 것은 사건이 아니다(그건 정상 동작이다).
   * 기다리지 않는다: 로그가 AI 호출을 더 느리게 만들면 안 된다.
   */
  await recordChainFailure(lastReason, hint, { feature, configured, attempts, chain })

  throw new GeminiCallError(lastReason, hint, attempts, lastReason === 'blocked' ? lastBlockReason : null)
}

/**
 * 사슬이 실패로 끝난 것을 관리자 로그에 남긴다. 사유는 reason.ts 의 Gemini 매핑 한 곳에서 접는다.
 * 기다린다: 기다리지 않으면 응답과 함께 사라진다 (lib/system-log/narrate.test.ts)
 */
async function recordChainFailure(
  reason: GeminiFailureReason,
  hint: string,
  ctx: { feature: string; configured: string | null | undefined; attempts: string[]; chain: string[] },
): Promise<void> {
  const [{ recordSystemEventAsync }, { classifySystemReason }] = await Promise.all([
    import('../system-log/record.ts'),
    import('../system-log/reason.ts'),
  ])
  await recordSystemEventAsync({
    source: 'host_ai',
    error: new Error(`${reason}: ${hint}`),
    reason: classifySystemReason({ geminiReason: reason }),
    feature: ctx.feature,
    blocksUser: true,
    hint: ctx.configured ?? undefined,
    context: { attempts: ctx.attempts, chain: ctx.chain },
  })
}

/**
 * JSON 응답을 요구하는 Gemini 호출. 설정 모델 → 폴백 모델 순으로 시도하고,
 * 일시적 실패는 지수 백오프로 재시도하며, 응답이 산문이면 그 안의 JSON을 건져낸다.
 *
 * 실패하면 GeminiCallError를 던진다 — 호출처는 `userMessage`를 그대로 화면에 보여주면 된다.
 */
export async function callGeminiJson(opts: CallGeminiJsonOptions): Promise<GeminiJsonResult> {
  const r = await runGeminiChain(opts, { json: true, accept: recoverJson })
  return { value: r.value, usage: r.usage, model: r.model, fallbackNotice: r.fallbackNotice }
}

/**
 * 텍스트 그대로가 필요한 Gemini 호출 — 재시도·모델 폴백·타임아웃은 JSON 호출과 **같다**.
 *
 * 왜 따로 있나(v0.7.678): 응답을 호출부가 직접 파싱해야 하는 자리(스트리밍 미리보기·산문
 * 프롬프트 생성)가 있어서 `callGeminiJson` 만으로는 공용부를 쓸 수 없었다. 그 자리들이
 * 각자 fetch 를 갖고 있었고, 거기에만 안전망이 없었다.
 */
export async function callGeminiText(opts: CallGeminiTextOptions): Promise<GeminiTextResult> {
  const r = await runGeminiChain(opts, { json: opts.responseJson ?? false, accept: null })
  return { text: r.text, usage: r.usage, model: r.model, fallbackNotice: r.fallbackNotice }
}
