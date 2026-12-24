/**
 * AI 게이트웨이 붙임쇠 (설계서 3.6.2, 3.13.1)
 *
 * 관문 자체는 `@ax/ai-gateway` 에 있다(v0.10.0 이관). 시간 제한, 마스킹, 폴백, 비용,
 * 전송 기록의 순서는 거기서 고정된다.
 *
 * 여기 남는 것은 하나뿐이다. **어느 문서 등급이 어느 모델까지 갈 수 있나** 는
 * 우리 회사 사실이지 모델 호출의 일반 문제가 아니다. 그래서 패키지는 그 판단을
 * 함수로 받고, 이 파일이 `lib/rfp/domain/doc-class.ts` 의 규칙을 끼워 넣는다.
 *
 * 호출처 넷은 이 파일의 `callWithFallback` 을 그대로 부른다. 등급 규칙이 바뀌어도
 * 호출처는 안 바뀌고, 관문 순서가 바뀌어도 이 파일은 안 바뀐다.
 */

import {
  callWithFallback as callGateway,
  type CallRequest as GatewayCallRequest,
  type CallResult,
  type GatewayDeps as GatewayCoreDeps,
  type GatewayStore as GatewayCoreStore,
  type TransferRecord as GatewayTransferRecord,
  type GateDecision,
  type ModelCaller as GatewayModelCaller,
} from '@ax/ai-gateway'
import { decideTransfer, type DocClass, type TransferDecision } from '../domain/doc-class.ts'
import { type AiModel } from './models.ts'
import { AI_CONTRACT_VERSION } from '@ax/ai-core'
import { reserveBudgetSlot, type AiLedger, type CallLogRow } from '../../ai/guarded-call.ts'
import { serverAiLedger } from '../../ai/ledger.ts'
import { BudgetDeniedError } from '../../ai/budget.ts'

export {
  TransferBlockedError,
  NoModelAvailableError,
  remask,
  type RawCallResult,
  type LlmCallRecord,
  type CallMeta,
  type CallResult,
} from '@ax/ai-gateway'

/** 우리 등급 어휘로 좁힌 이름들 */
export type CallRequest = GatewayCallRequest<DocClass>
export type TransferRecord = GatewayTransferRecord<DocClass>
export type GatewayStore = GatewayCoreStore<DocClass>
export type ModelCaller = GatewayModelCaller<AiModel, DocClass>

/** 호출처는 창구와 호출 함수만 준다. 등급 관문은 이 파일이 끼운다 */
/**
 * 게이트웨이가 쓰는 것에 **원장 기록**을 더한다.
 *
 * 비용은 호출이 끝나야 안다. 그래서 부른 자리에서 그때 쌓는다 —
 * 나중에 rfp_llm_calls 를 훑어 합치면 그 합계는 훑는 시점의 규칙으로 계산한 값이 되고,
 * 한도는 「그때 얼마를 썼나」로 재야 한다.
 *
 * 없으면 안 쌓는다. 시험이 원장 없이도 게이트웨이를 돌릴 수 있어야 한다
 */
export type GatewayDeps = Omit<GatewayCoreDeps<AiModel, DocClass>, 'gate'> & {
  recordUsage?: (costKrw: number) => Promise<void>
  /**
   * 공통 AI 원장(ai_llm_calls). 안 주면 서버 원장에 적는다.
   *
   * 예산은 이 원장을 센다. RFP 호출이 rfp_llm_calls 에만 남으면 `rfp` 상한은
   * 끝난 호출을 한 건도 못 세고 동시에 나가는 호출만 막는다 (실측 2026-12-24: 최근 7일 0줄).
   * rfp_llm_calls 는 화면이 쓰므로 그대로 두고, 같은 호출을 여기에도 한 줄 남긴다
   */
  ledger?: AiLedger
}

/** 이 모델에 이 문서를 보내도 되나 */
function docClassGate(model: AiModel, req: CallRequest): GateDecision {
  const d: TransferDecision = decideTransfer({
    docClass: req.docClass,
    allowedDocClasses: model.allowedDocClasses,
    retention: model.retention,
    adminApproved: req.adminApproved,
    internal: model.internal,
  })
  return d.allowed ? { allowed: true, internal: d.internal } : { allowed: false, reason: d.reason }
}

/**
 * 이 창구의 예산 이름.
 *
 * 관문 쪽 `purpose` 는 «무엇을 하려고» 이고 예산은 «어느 기능» 단위다. RFP 의 AI 는
 * 한 예산을 나눠 쓰므로 여기서 한 이름으로 묶는다. 나중에 갈라야 하면
 * ai_call_budget 에 줄을 더하고 이 함수만 고친다.
 */
const RFP_BUDGET_FEATURE = 'rfp'

/** 공통 원장 줄의 바탕. 프롬프트도 키도 싣지 않는다 */
function ledgerBase(purpose: string): Pick<CallLogRow, 'surface' | 'purpose' | 'actor_id' | 'key_ref' | 'contract_version'> {
  return {
    surface: RFP_BUDGET_FEATURE, purpose, actor_id: null, key_ref: null,
    contract_version: AI_CONTRACT_VERSION,
  }
}

/** 원장을 못 적었다고 사용자의 일을 멈추지 않는다. 다만 조용히 넘어가지도 않는다 */
async function writeLedger(ledger: AiLedger, row: CallLogRow): Promise<void> {
  try {
    await ledger.recordCall(row)
  } catch (e) {
    console.error('[rfp] 공통 원장 기록 실패', e instanceof Error ? e.message : e)
  }
}

/** 사슬 한 판 동안 두드린 모델 하나의 결과 */
interface Attempt {
  model: AiModel | undefined
  inputTokens: number
  outputTokens: number
  costKrw: number
  latencyMs: number
  ok: boolean
  error: string | null
}

/**
 * 부르는 쪽의 장부(rfp_llm_calls)는 그대로 두고, 시도 내역만 모은다.
 * 공통 원장에는 사슬이 끝난 뒤 **한 판에 한 줄**을 적는다(ledgerRowForChain)
 */
function collectAttempts(store: GatewayStore, chain: readonly AiModel[], attempts: Attempt[]): GatewayStore {
  return {
    async recordCall(r) {
      attempts.push({
        model: chain.find((m) => m.id === r.modelId),
        inputTokens: r.inputTokens, outputTokens: r.outputTokens, costKrw: r.costKrw,
        latencyMs: r.latencyMs, ok: r.ok, error: r.error,
      })
      return store.recordCall(r)
    },
    recordTransfer: (r) => store.recordTransfer(r),
  }
}

/**
 * 사슬 한 판을 원장 한 줄로 만든다. 두드린 모델이 없으면(등급 관문이 다 막음) 나간 것이 없으므로 null.
 *
 * 왜 한 줄인가: 폴백 단계마다 한 줄이면 논리 호출 하나가 분당 한도를 셋까지 쓰고,
 * Gemini 공통 호출기(사슬 한 판에 한 줄)와 세는 기준이 갈린다(3차 리뷰).
 * 모델은 실제로 답한 것, 다 실패했으면 마지막으로 시도한 것. 실패 때는 시도 내역을 오류 칸에 줄여 적는다.
 * 모델 이름은 사슬에서 찾는다. RFP 장부의 모델 번호는 우리 표의 번호라 원장 독자가 못 읽는다
 */
function ledgerRowForChain(purpose: string, attempts: readonly Attempt[]): CallLogRow | null {
  if (attempts.length === 0) return null
  const answered = attempts.find((a) => a.ok)
  const last = answered ?? attempts[attempts.length - 1]
  const summary = answered
    ? null
    : attempts.map((a) => `${a.model?.modelName ?? '?'}: ${a.error ?? 'error'}`).join(' | ').slice(0, 1000)
  return {
    ...ledgerBase(purpose),
    provider_id: last.model?.vendorId ?? null,
    model_name: last.model?.modelName ?? null,
    input_tokens: last.inputTokens, output_tokens: last.outputTokens,
    // 실패한 시도도 공급자 요금을 쓸 수 있다. 돈은 합친다
    cost_krw: attempts.reduce((n, a) => n + (a.costKrw ?? 0), 0),
    latency_ms: attempts.reduce((n, a) => n + (a.latencyMs ?? 0), 0),
    ok: !!answered,
    error: summary,
  }
}

/**
 * 등급 관문 위에 **예산 관문**을 얹는다.
 *
 * 왜 여기인가: 벤더를 부르는 길이 셋인데(가림 한 겹, Gemini 공통 호출기, 이 관문)
 * 상한을 창구마다 붙이면 언젠가 한 곳이 빠지고, 빠진 그 길로 예산 밖 호출이 나간다.
 * 실측 2026-09-20: 상한을 아는 자리가 0곳이라 하루 23,318건이 나갔고 그중 22,131건은
 * 어차피 한도로 실패했다 — 보내 봐야 못 가는 호출이었다.
 *
 * 막히면 **모델을 한 번도 안 두드리고** 던진다. 등급 관문보다 먼저 서는 이유는,
 * 예산이 없으면 어느 모델로 가든 결과가 같기 때문이다.
 */
export async function callWithFallback(
  chain: readonly AiModel[],
  req: CallRequest,
  deps: GatewayDeps,
): Promise<CallResult> {
  const ledger = deps.ledger ?? serverAiLedger()

  // 확인과 예약을 함께 받는다. 확인만 하면 같은 순간에 온 호출끼리(인스턴스를 넘어서도) 서로를 못 본다
  const { decision, release } = await reserveBudgetSlot(RFP_BUDGET_FEATURE)
  if (!decision.allowed) {
    // 거절도 원장에 남긴다. 표기는 공통 갈래(guarded-call askBudget)와 같다
    const err = new BudgetDeniedError(decision)
    await writeLedger(ledger, {
      ...ledgerBase(req.purpose), provider_id: null, model_name: null,
      input_tokens: null, output_tokens: null, cost_krw: null, latency_ms: 0,
      ok: false, error: err.message.slice(0, 1000),
    })
    throw err
  }

  const attempts: Attempt[] = []
  let result: CallResult
  try {
    result = await callGateway(chain, req, {
      ...deps, store: collectAttempts(deps.store, chain, attempts), gate: docClassGate,
    })
  } finally {
    // 사슬 한 판에 원장 한 줄. 성공이든 실패든 적은 뒤에 예약을 푼다
    const row = ledgerRowForChain(req.purpose, attempts)
    if (row) await writeLedger(ledger, row)
    // 서버리스에서 사라지지 않게 기다린다
    await release()
  }

  // 쓴 만큼 원장에 쌓는다. 쌓기가 실패해도 이미 받아 온 답을 버리지 않는다 —
  // 그러면 사용자는 돈을 쓰고 아무것도 못 받는다
  if (deps.recordUsage) {
    try {
      await deps.recordUsage(result.meta.costKrw)
    } catch {
      // 부르는 쪽이 이미 사유를 남긴다. 여기서 또 삼키지 않게 기록은 그쪽 몫이다
    }
  }
  return result
}
