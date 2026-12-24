'use client'

// 영수증 판독 모델 카드
//
// 영수증 판독만 따로 빠른 모델로 돌릴 수 있게 한다. 비워 두면 공통 Gemini 모델을 따른다.
// 저장값은 META expense_ocr_model, 판독은 lib/expense/ocr.ts 가 pickExpenseOcrModel 로 읽는다.
// 고르는 부품은 공급자 카드와 같은 ModelSelectField (모델 선택 모달, 가용성까지 보임, §2-5 동종 UI 통일)

import { useEffect, useState, useTransition } from 'react'
import { ScanLine, CheckCircle, XCircle, AlertTriangle, Loader2 } from 'lucide-react'
import SettingsCard from '@/components/ui/settings/SettingsCard'
import StatusPill from '@/components/ui/settings/StatusPill'
import FieldNote from '@/components/ui/settings/FieldNote'
import { EXPENSE_OCR_MODEL_TERMS as T } from '@/lib/terms/expense'
import { isOcrCapableModel, type OcrModelHealth } from '@/lib/expense/ocr-model'
import ModelSelectField from './ModelSelectField'
import { saveExpenseOcrModel, checkExpenseOcrModel } from './actions'

interface Props {
  /** Gemini 키가 저장돼 있나. 없으면 목록을 받을 수 없다 */
  hasKey: boolean
  /** 따로 저장한 판독 모델. 없으면 공통 모델을 따른다 */
  savedModel: string | null
  /** 공통 Gemini 모델 (저장값, 없으면 코드 기본값) */
  commonModel: string
}

/** 확인 결과. 어느 모델을 확인한 것인지 함께 둔다 (모델을 바꾸면 다시 확인한다) */
interface CheckResult {
  model: string
  health: OcrModelHealth | null
}

export default function ExpenseOcrModelSettings({ hasKey, savedModel, commonModel }: Props) {
  const [saved, setSaved] = useState<string | null>(savedModel)
  // 공통으로 되돌리면 고르는 칸을 새로 그린다 (그 부품은 처음 값만 받는다)
  const [fieldKey, setFieldKey] = useState(0)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'danger'; text: string } | null>(null)
  const [pending, start] = useTransition()
  const [check, setCheck] = useState<CheckResult | null>(null)
  const effective = saved ?? commonModel

  // 판독 모델을 지금 키로 부를 수 있는지 카드가 열린 뒤 묻는다 (페이지 렌더를 확인 호출에 묶지 않는다)
  useEffect(() => {
    if (!hasKey) return
    let alive = true
    checkExpenseOcrModel()
      .then((r) => { if (alive) setCheck({ model: effective, health: r.ok ? r.health ?? null : null }) })
      .catch(() => { if (alive) setCheck({ model: effective, health: null }) })
    return () => { alive = false }
  }, [hasKey, effective])

  async function handleSave(model: string): Promise<{ ok: boolean; error?: string }> {
    setMsg(null)
    const r = await saveExpenseOcrModel(model)
    if (r.ok) {
      setSaved(model.trim() || null)
      // 저장 확인 결과로 카드 상태를 바로 바꾼다 (공유 기록에도 같은 값이 적혔다)
      setCheck({ model: model.trim() || commonModel, health: r.health ?? null })
    }
    if (r.ok && r.warning) setMsg({ tone: 'warn', text: r.warning })
    return r
  }

  function handleFollowCommon() {
    setMsg(null)
    start(async () => {
      const r = await saveExpenseOcrModel('')
      if (r.ok) {
        setSaved(null)
        setFieldKey((k) => k + 1)
        setCheck({ model: commonModel, health: r.health ?? null })
      }
      setMsg(r.ok ? { tone: 'ok', text: T.saved } : { tone: 'danger', text: r.error ?? T.saveFailed })
    })
  }

  const checking = hasKey && check?.model !== effective
  // 결과는 지금 판독 모델을 확인한 것일 때만 쓴다
  const health = !checking && check && check.health?.model === effective ? check.health : null
  const checkFailed = hasKey && !checking && (!health || health.state === 'unchecked')

  return (
    <SettingsCard title="영수증 판독 모델" headingLevel={2} icon={<ScanLine size={16} />} description={T.description}>
      {checking && (
        <p role="status" style={{ marginBottom: 'var(--space-3)' }}>
          <StatusPill tone="info"><Loader2 size={12} className="ai-chat-spin" />{T.checking}</StatusPill>
        </p>
      )}
      {health?.state === 'down' && (
        <p role="alert" style={{ marginBottom: 'var(--space-3)' }}>
          <StatusPill tone="danger">
            <AlertTriangle size={12} />
            {saved ? T.savedModelDown(health.model, health.servingModel) : T.commonModelDown(health.model, health.servingModel)}
          </StatusPill>
        </p>
      )}
      {health?.state === 'keyRejected' && (
        <p role="alert" style={{ marginBottom: 'var(--space-3)' }}>
          <StatusPill tone="danger"><XCircle size={12} />{T.keyRejected}</StatusPill>
        </p>
      )}
      {checkFailed && (
        <p role="status" style={{ marginBottom: 'var(--space-3)' }}>
          <StatusPill tone="neutral"><AlertTriangle size={12} />{T.checkUnavailable}</StatusPill>
        </p>
      )}
      <ModelSelectField
        key={fieldKey}
        provider="gemini"
        hasKey={hasKey}
        savedModel={saved}
        defaultModel={commonModel}
        onSave={handleSave}
        acceptModel={isOcrCapableModel}
      />
      {saved ? (
        <div style={{ marginTop: 'var(--space-3)' }}>
          <button type="button" className="btn-ghost" disabled={pending} onClick={handleFollowCommon}>
            {pending ? T.saving : T.followCommon(commonModel)}
          </button>
        </div>
      ) : null}
      {msg && (
        <p role="status">
          <StatusPill tone={msg.tone}>
            {msg.tone === 'ok' ? <CheckCircle size={12} /> : msg.tone === 'warn' ? <AlertTriangle size={12} /> : <XCircle size={12} />}
            {msg.text}
          </StatusPill>
        </p>
      )}
      <FieldNote>{hasKey ? T.note : T.needKey}</FieldNote>
    </SettingsCard>
  )
}
