'use client'

// 영수증 판독 모델 카드
//
// 영수증 판독만 따로 빠른 모델로 돌릴 수 있게 한다. 비워 두면 공통 Gemini 모델을 따른다.
// 저장값은 META expense_ocr_model, 판독은 lib/expense/ocr.ts 가 pickExpenseOcrModel 로 읽는다.
// 고르는 부품은 공급자 카드와 같은 ModelSelectField (모델 선택 모달, 가용성까지 보임, §2-5 동종 UI 통일)

import { useState, useTransition } from 'react'
import { ScanLine, CheckCircle, XCircle } from 'lucide-react'
import SettingsCard from '@/components/ui/settings/SettingsCard'
import StatusPill from '@/components/ui/settings/StatusPill'
import FieldNote from '@/components/ui/settings/FieldNote'
import { EXPENSE_OCR_MODEL_TERMS as T } from '@/lib/terms/expense'
import { isOcrCapableModel } from '@/lib/expense/ocr-model'
import ModelSelectField from './ModelSelectField'
import { saveExpenseOcrModel } from './actions'

interface Props {
  /** Gemini 키가 저장돼 있나. 없으면 목록을 받을 수 없다 */
  hasKey: boolean
  /** 따로 저장한 판독 모델. 없으면 공통 모델을 따른다 */
  savedModel: string | null
  /** 공통 Gemini 모델 (저장값, 없으면 코드 기본값) */
  commonModel: string
}

export default function ExpenseOcrModelSettings({ hasKey, savedModel, commonModel }: Props) {
  const [saved, setSaved] = useState<string | null>(savedModel)
  // 공통으로 되돌리면 고르는 칸을 새로 그린다 (그 부품은 처음 값만 받는다)
  const [fieldKey, setFieldKey] = useState(0)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, start] = useTransition()

  async function handleSave(model: string): Promise<{ ok: boolean; error?: string }> {
    setMsg(null)
    const r = await saveExpenseOcrModel(model)
    if (r.ok) setSaved(model.trim() || null)
    return r
  }

  function handleFollowCommon() {
    setMsg(null)
    start(async () => {
      const r = await saveExpenseOcrModel('')
      if (r.ok) {
        setSaved(null)
        setFieldKey((k) => k + 1)
      }
      setMsg(r.ok ? { ok: true, text: T.saved } : { ok: false, text: r.error ?? T.saveFailed })
    })
  }

  return (
    <SettingsCard title="영수증 판독 모델" headingLevel={2} icon={<ScanLine size={16} />} description={T.description}>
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
          <StatusPill tone={msg.ok ? 'ok' : 'danger'}>
            {msg.ok ? <CheckCircle size={12} /> : <XCircle size={12} />}
            {msg.text}
          </StatusPill>
        </p>
      )}
      <FieldNote>{hasKey ? T.note : T.needKey}</FieldNote>
    </SettingsCard>
  )
}
