'use client'

// 견적 작성·수정
//
// **왜 모달인가**: 견적은 딜을 보면서 쓴다. 별도 화면으로 보내면 지금 보던 맥락
// (회사·단계·지난 미팅)이 끊기고, 사용자는 두 화면을 오가며 숫자를 옮겨 적는다.
//
// **합계는 여기서 계산하지만 저장하지 않는다.** 화면이 보여 주는 숫자는 미리보기이고,
// 저장되는 값은 서버가 같은 함수(quote-math)로 다시 계산한 것이다.
// 두 곳이 같은 함수를 쓰므로 눈에 보이는 값과 저장되는 값이 갈리지 않고,
// 브라우저를 조작해도 총액은 바뀌지 않는다.

import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { Plus, X } from 'lucide-react'
import ReorderList from '@/components/ui/ReorderList'
import QuoteTermLines from './QuoteTermLines'
import QuoteFillPanel, { QuoteFillButtons, type QuoteFillMode } from './QuoteFillPanel'
import QuoteTotals, { QuoteFold } from './QuoteTotals'
import NbModal from '@/components/ui/nb/NbModal'
import NbButton from '@/components/ui/nb/NbButton'
import FormErrorBanner from '@/components/ui/FormErrorBanner'
import DateField from '@/components/ui/DateField'
import RecordPickerField, { type RecordOption, type RecordSearch } from '@/components/ui/RecordPicker'
import {
  computeLine, computeTotals, needsApproval, DEFAULT_DISCOUNT_APPROVAL_PCT,
  type RoundingMode,
} from '@/lib/crm/domain/quote-math'
import { formatAmount } from '@/app/(crm)/crm/deals/amount'
import {
  LINE_KIND_LABEL, LINE_KIND_ORDER, LINE_KIND_QUANTITY_LABEL,
  LINE_KIND_PRICE_LABEL, LINE_KIND_UNIT, LINE_KIND_HINT, LINE_KIND_PRICE_BASIS,
  type QuoteLineKind,
} from '@/lib/terms/cost'
import {
  ACTION,
  progress,
  QUOTE,
  fillSpecSplit,
  quoteEditTitle,
  QUOTE_LINES_LOCKED,
  sectionDefaultName,
  approvalNeeded, PRICEBOOK,
  QUOTE_TERMS_EDIT,
} from '@/lib/terms'
import QuoteLineSpecFields from '@/components/ui/crm/QuoteLineSpecFields'
import QuoteLinePeriodFields from '@/components/ui/crm/QuoteLinePeriodFields'
import QuoteLineQuantityFields from '@/components/ui/crm/QuoteLineQuantityFields'
import QuoteLineFormula from '@/components/ui/crm/QuoteLineFormula'
import QuoteProductFill from './quote-fill/QuoteProductFill'
import LineSource from './quote-fill/LineSource'
import AutoFilledList from './quote-fill/AutoFilledList'
import QuoteTextEditor from './quote-fill/QuoteTextEditor'
import LineTextLink from './quote-fill/LineTextLink'
import BudgetFit from './quote-fill/BudgetFit'
import { useProductCatalog } from './quote-fill/use-product-catalog'
import { priceDraft, lineAmountsOf, lockIfHuman } from './quote-fill/draft-pricing'

import styles from './quote-panel.module.css'
import { noteToHtml, noteToPlain } from '@/lib/crm/domain/quote-note'

// 특기사항 편집기 — 견적서 화면의 바로 고치기와 같은 부품, 같은 도구다(P0145)
const TiptapEditor = dynamic(() => import('@/components/ui/TiptapEditor'), { ssr: false })

// 폼의 «모양»은 옆 파일에 있다. 여기서는 동작만 다룬다.
// 재수출하는 이유: 견적서 보기·딜 상세가 이미 이 경로로 import 하고 있다 —
// 경로를 바꾸면 그 화면들이 같이 깨지고, 그건 이 항목이 하려던 일이 아니다.
import QuoteSupplierFields, { supplierPatch } from './QuoteSupplierFields'
export type { QuoteLineDraft, QuoteDraft } from './quote-draft-shape'
export { newQuoteDraft, quoteToDraft } from './quote-draft-shape'
import {
  emptyLine, toLinePayload, sellsByTime, sharedRatePeriod, sharedRateHours, anyRateHours, rateSectionApplies,
  lineFormulaText,
  type QuoteLineDraft, type QuoteDraft, type ProductJson,
} from './quote-draft-shape'

interface Props {
  dealId: string
  initial: QuoteDraft
  onClose: () => void
  onSaved: () => void
}


export default function QuoteEditorModal({ dealId, initial, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState<QuoteDraft>(initial)
  /**
   * 채우기 — 말로 적거나, 이미 만들어 둔 견적서 파일을 올린다.
   *
   * **AI 가 저장하지 않는다.** 폼에 채워 넣기만 하고, 사람이 보고 고친 뒤 저장한다(§5-3).
   * 채우는 일 자체는 `QuoteFillPanel` 이 맡는다 — 여기는 «어느 것이 열려 있나»만 안다.
   */
  const [fill, setFill] = useState<QuoteFillMode>(null)
  /**
   * 이 딜에 붙은 사람들 — 견적을 «누구 앞으로» 보내는지 고르는 후보다.
   * 회사 전체 인물이 아니라 **딜에 붙은 사람만** 준다: 견적은 이 건의 문서이고,
   * 회사에 100명이 있어도 이 건과 상관없는 사람을 고를 이유가 없다.
   */
  const [people, setPeople] = useState<{ id: string; name: string; title: string | null }[]>([])
  /**
   * 고를 수 있는 거래 조건.
   *
   * **새 견적이면 «기본» 조건을 미리 켜 둔다** — 매번 같은 것을 고르게 하면
   * 언젠가 빠뜨리고, 빠진 조건은 계약 분쟁에서 문제가 된다.
   */
  const [terms, setTerms] = useState<{ id: string; title: string; body: string; isDefault: boolean }[]>([])
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const res = await fetch('/api/crm/quote-terms')
        if (!res.ok) return
        const body = await res.json()
        if (!alive) return
        const list = (body.items ?? []) as { id: string; title: string; body: string; isDefault: boolean; isActive: boolean }[]
        const usable = list.filter((t) => t.isActive)
        setTerms(usable)
        // 새 견적일 때만 기본을 켠다 — 고친 견적에서 사용자가 뺀 조건을 되살리면 안 된다
        setDraft((d) => (d.id || d.termIds.length > 0
          ? d
          : { ...d, termIds: usable.filter((t) => t.isDefault).map((t) => t.id) }))
      } catch { /* 조건을 못 불러와도 견적은 저장된다 */ }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const res = await fetch(`/api/crm/deals/${dealId}/contacts`)
        if (!res.ok) return
        const body = await res.json()
        if (!alive) return
        setPeople((body.items ?? []).map((c: { personId: string; name?: string; personName?: string; title?: string | null }) => ({
          id: c.personId, name: c.personName ?? c.name ?? '(이름 없음)', title: c.title ?? null,
        })))
      } catch { /* 후보를 못 불러와도 견적은 저장된다 — 담당자는 선택 사항이다 */ }
    })()
    return () => { alive = false }
  }, [dealId])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isEdit = Boolean(draft.id)
  // 보낸 견적의 항목은 서버가 거절한다 — 화면에서도 미리 잠가 둔다.
  // 잠그지 않으면 사용자는 다 고친 뒤 저장에서야 "안 됩니다"를 듣는다.
  const linesLocked = Boolean(draft.status && draft.status !== 'DRAFT')

  // 금액 표시 자리를 그릴까. 「축이 서나」와 다른 질문이고 규칙은 도메인 한 곳에 있다
  const rateApplies = rateSectionApplies(draft.lines)
  const sharedPeriod = sharedRatePeriod(draft.lines)
  // 기간을 안 적었어도 수량이 시간이면 환산이 선다 — 미리보기와 안내가 그 사실을 본다
  const sharedHours = sharedRateHours(draft.lines)
  // 안내는 「한 줄이라도 되나」를 본다 — 합계 환산이 서느냐와 다른 질문이다
  const anyHours = anyRateHours(draft.lines)

  const setLine = (i: number, patch: Partial<QuoteLineDraft>) => {
    setDraft((d) => ({
      ...d,
      lines: d.lines.map((l, idx) => (idx === i ? lockIfHuman(l, patch) : l)),
    }))
  }

  // 품목 고르기와 그 자리에서 만들기 — 고르면 그날 정상가와 출처가 붙는다
  const { searchProducts, pickProduct, createProduct } = useProductCatalog(draft, setLine)

  /*
    **합계는 서버와 같은 함수(priceQuote)로 센다.** 새 칸(정상가, 매년, 비율, 묶음 절사)이 없으면
    예전 computeTotals 그대로이고, 있으면 1회와 매년을 가른다. 화면과 저장이 갈리지 않는다.
  */
  const priced = useMemo(() => priceDraft(draft), [draft])
  const totals = priced.totals
  const approval = priced.approvalRequired

  const save = async () => {
    setError(null)

    // 빈 줄은 저장하지 않는다 — 사용자가 실수로 남긴 마지막 빈 칸이 항목으로 남으면
    // 견적서에 이름 없는 0원 줄이 인쇄된다
    const lines = draft.lines
      .filter((l) => l.name.trim().length > 0)
      .map(toLinePayload)

    if (!draft.title.trim()) { setError('견적 제목을 입력해 주세요.'); return }
    if (lines.length === 0) { setError('항목을 최소 하나 입력해 주세요. 이름이 있어야 저장됩니다.'); return }

    setSaving(true)
    try {
      const payload = {
        dealId,
        title: draft.title.trim(),
        currency: draft.currency,
        validUntil: draft.validUntil || null,
        notesMd: draft.notesMd.trim() || null,
        recipientPersonId: draft.recipientPersonId,
        termIds: draft.termIds,
        // 이 견적만의 공급자 칸 — 달라진 칸만 간다, 보낸 견적은 서버가 막는다 (I08c)
        ...(linesLocked ? {} : (() => { const s = supplierPatch(initial.supplier, draft.supplier); return s ? { supplier: s } : {} })()),
        // 저장된 견적은 사람이 고친 문구가 그대로 간다, 서버가 고른 조건보다 이것을 먼저 쓴다
        ...(draft.termLines !== null ? { termsSnapshot: draft.termLines } : {}),
        // 절사 지시는 **항목과 함께** 잠긴다 — 보낸 견적의 금액은 못 고친다
        ...(linesLocked ? {} : {
          roundingUnit: draft.roundingUnit,
          roundingMode: draft.roundingMode,
          supplyRoundingUnit: draft.supplyRoundingUnit ?? 0,
          sections: draft.sections.map((x) => ({ id: x.id ?? null, name: x.name, roundingUnit: x.roundingUnit ?? 0, businessTypeKey: x.businessTypeKey ?? null })),
          // 가격 기준 — 예산과 자동으로 채운 값, 조건. 안 실으면 다시 저장할 때 사라진다
          budgetMinor: draft.budgetMinor ?? null,
          budgetIncludesTax: draft.budgetIncludesTax ?? false,
          autoFilled: draft.autoFilled ?? [],
          fillConditions: draft.fillConditions ?? {},
          fillText: draft.fillText ?? '',
          // AI 가 읽고 사람이 받아들인 낱말 — 저장되면 품목 별칭이 된다
          learnedAliases: draft.learnedAliases ?? [],
          /*
            금액 표시도 함께 보낸다. **안 실으면 화면에서 고른 축이 저장하는 순간 사라진다** —
            이 파일의 초안 모양(quote-draft-shape)이 생긴 이유와 같은 사고다.
            넷이 한 벌이라 함께 간다(하나만 보내면 나머지가 앞 판으로 남는다).
          */
          rateAxisKeys: draft.rateAxisKeys,
          lineNoteKeys: draft.lineNoteKeys,
          totalConvKeys: draft.totalConvKeys,
          rateHoursPerMonth: draft.rateHoursPerMonth || null,
        }),
        ...(linesLocked ? {} : { lines }),
        ...(isEdit ? { version: draft.version } : {}),
      }
      const res = await fetch(isEdit ? `/api/crm/quotes/${draft.id}` : '/api/crm/quotes', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json()
      if (!res.ok) {
        // 서버가 무엇이 문제인지 한국어로 말한다 — 그 말을 그대로 보여 준다
        setError(body?.error?.message ?? '견적을 저장하지 못했습니다.')
        return
      }
      onSaved()
    } catch {
      setError('견적을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <NbModal
      title={quoteEditTitle(isEdit)}
      onClose={onClose}
      maxWidth={980}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
          <NbButton variant="ghost" onClick={onClose} disabled={saving}>{ACTION.cancel}</NbButton>
          <NbButton onClick={() => void save()} disabled={saving}>
            {saving ? progress(ACTION.save) : ACTION.save}
          </NbButton>
        </div>
      }
    >
      <div className={styles.form}>
        {error && <FormErrorBanner message={error} />}

        <div className={styles.headFields}>
          <div className={styles.field}>
            <label className="label" htmlFor="quote-title">{QUOTE.title}</label>
            <input
              id="quote-title"
              className="input-field"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              placeholder="예: 2026년 GPU 인프라 구축 견적"
            />
          </div>
          <div className={styles.field}>
            <label className="label" htmlFor="quote-valid">{QUOTE.validUntil}</label>
            <DateField
              id="quote-valid"
              value={draft.validUntil}
              onValueChange={(v) => setDraft((d) => ({ ...d, validUntil: v }))}
            />
          </div>
          {/*
            받는 사람. 딜에 사람이 하나도 안 붙어 있으면 고를 것이 없으므로 자리를 만들지 않는다 —
            빈 드롭다운은 «고를 수 있는데 비었다»로 읽혀 사람을 헤매게 한다.
          */}
          {!linesLocked && (
            <QuoteSupplierFields
              value={draft.supplier} fieldClassName={styles.field} disabled={saving}
              onChange={(supplier) => setDraft((d) => ({ ...d, supplier }))}
            />
          )}
          {people.length > 0 && (
            <div className={styles.field}>
              <label className="label" htmlFor="quote-recipient">{QUOTE.recipient}</label>
              <select
                id="quote-recipient"
                className="input-field"
                value={draft.recipientPersonId ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, recipientPersonId: e.target.value || null }))}
              >
                <option value="">{QUOTE.recipientNone}</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>{p.title ? `${p.name} ${p.title}` : p.name}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/*
          단추 넷이 **두 무리**다(사용자 지적 2026-09-19: 「버튼의 배치가 왜이렇지?」).

          왼쪽 무리는 **채우기** — 여러 줄이 한꺼번에 들어온다. 말로 적거나, 이미 만들어 둔
          견적서 파일을 올린다. 둘 다 사람이 확인한 뒤에 들어간다(§5-3).
          오른쪽 무리는 **추가** — 빈 줄 하나가 는다.

          예전에는 넷이 같은 ghost 로 화면 폭에 흩어져 있어, 어느 것이 자주 쓰는 것인지도
          성격이 다른지도 안 보였다. 지금은 오른쪽에 모으고, 가장 자주 누르는
          「항목 추가」에만 테두리를 준다.
        */}
        <div className={styles.linesHead}>
          <span className={styles.sectionTitle}>{QUOTE.lines}</span>
          {!linesLocked && (
            <div className={styles.lineActions}>
              {/*
                **채우기 둘.** 말로 적거나, 이미 만들어 둔 견적서 파일을 올린다.
                AI 가 저장하지는 않는다. 폼에 채워 넣기만 하고 사람이 보고 고친다(§5-3).
              */}
              <QuoteFillButtons mode={fill} onMode={setFill} />

              <span className={styles.actionSep} aria-hidden />

              {/*
                **묶음은 선택이다.** 안 만들면 예전과 똑같은 한 표다.
                항목이 스무 줄 넘어가면 고객이 무엇이 무엇인지 모르는데, 그때 쓰라고 둔다.
              */}
              <NbButton
                variant="ghost"
                onClick={() => setDraft((d) => ({
                  ...d, sections: [...d.sections, { name: sectionDefaultName(d.sections.length) }],
                }))}
              >
                <Plus size={16} /> {QUOTE.addSection}
              </NbButton>
              {/* 이 화면에서 가장 자주 누르는 단추. 하나만 테두리를 줘서 눈이 먼저 닿게 한다 */}
              <NbButton
                variant="secondary"
                onClick={() => setDraft((d) => ({ ...d, lines: [...d.lines, emptyLine()] }))}
              >
                <Plus size={16} /> {QUOTE.addLine}
              </NbButton>
            </div>
          )}
        </div>

        {linesLocked && (
          <div className={styles.approvalNote}>
            {QUOTE_LINES_LOCKED}
          </div>
        )}

        {/*
          채우기 상자 — 말로 적는 칸, 파일 고르기, 그리고 **넣기 전 검수 목록**.
          검수를 거치는 이유는 하나다: 견적은 고객에게 나가는 문서라,
          AI 가 읽은 값이 사람 눈을 거치지 않고 들어가면 안 된다(§5-3).
        */}
        {!linesLocked && fill === 'product' && (
          <QuoteProductFill dealId={dealId} draft={draft} onDraftChange={setDraft} onClose={() => setFill(null)} />
        )}
        {!linesLocked && (
          <QuoteFillPanel
            mode={fill}
            draft={draft}
            onDraftChange={setDraft}
            onClose={() => setFill(null)}
            onError={setError}
          />
        )}

        {/* 말로 채우기 — 표 위에 늘 열려 있다. 멈추면 표가 고쳐지고 글은 견적과 함께 저장된다 */}
        {!linesLocked && <QuoteTextEditor dealId={dealId} draft={draft} onDraftChange={setDraft} />}

        {draft.sections.length > 0 && (
          <ul className={styles.sectionList}>
            {draft.sections.map((sec, si) => (
              <li key={si} className={styles.sectionItem}>
                <span className={styles.sectionNo}>{si + 1}</span>
                <input
                  className="input-field"
                  value={sec.name}
                  disabled={linesLocked}
                  aria-label={`${si + 1}번째 ${QUOTE.sectionLabel} 이름`}
                  onChange={(e) => setDraft((d) => ({
                    ...d,
                    sections: d.sections.map((x, j) => (j === si ? { ...x, name: e.target.value } : x)),
                  }))}
                />
                {!linesLocked && (
                  <button
                    type="button"
                    className={styles.lineRemove}
                    aria-label={`${sec.name} ${QUOTE.sectionLabel} 빼기`}
                    /*
                      묶음을 빼도 **항목은 남는다.** 뒤 묶음을 가리키던 항목의 인덱스가
                      하나씩 당겨지므로 여기서 함께 고친다 — 안 그러면 엉뚱한 묶음에 붙는다.
                    */
                    onClick={() => setDraft((d) => ({
                      ...d,
                      sections: d.sections.filter((_, j) => j !== si),
                      lines: d.lines.map((l) => {
                        if (l.sectionIndex === si) return { ...l, sectionIndex: null }
                        if (typeof l.sectionIndex === 'number' && l.sectionIndex > si) {
                          return { ...l, sectionIndex: l.sectionIndex - 1 }
                        }
                        return l
                      }),
                    }))}
                  >
                    <X size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {/*
          **항목 순서를 사람이 정한다**(v0.7.695 · 사용자 지시 「항목들 위아래로 조정도 되야 하고」).

          견적서는 읽는 순서가 곧 설득의 순서다 — 무엇을 먼저 보여 줄지는 만든 사람이 정한다.
          그런데 지금까지는 «만든 순서»로 고정이라, 순서를 바꾸려면 지우고 다시 넣어야 했다.

          `ReorderList` 는 영업 단계에서 만든 공용 부품을 그대로 쓴다(§0 — 같은 성격을
          두 번 만들지 않는다). 손잡이로 끌거나 위/아래 버튼으로 옮긴다.
        */}
        <ReorderList
          items={draft.lines}
          getId={(l) => l.id ?? `new-${draft.lines.indexOf(l)}`}
          getLabel={(l) => l.name || '이름 없는 항목'}
          disabled={linesLocked}
          className={styles.lines}
          itemClassName={styles.line}
          onReorder={(ids) => setDraft((prev) => {
            const byId = new Map(prev.lines.map((l, i) => [l.id ?? `new-${i}`, l]))
            const next = ids.map((id) => byId.get(id)).filter(Boolean) as QuoteLineDraft[]
            // 하나라도 못 찾으면 순서를 바꾸지 않는다 — 항목이 사라지는 것보다 안 바뀌는 편이 낫다
            return next.length === prev.lines.length ? { ...prev, lines: next } : prev
          })}
        >
          {(line, i, controls) => {
            const amounts = lineAmountsOf(priced, i, {
              quantity: line.quantity || 0,
              unitPriceMinor: line.unitPriceMinor || 0,
              discountPercent: line.discountPercent || 0,
              specialDiscountPercent: line.specialDiscountPercent?.trim() ? line.specialDiscountPercent : null,
              taxRate: line.taxRate || 0,
              // 기간을 안 넘기면 화면은 한 달치를, 서버는 두 달치를 센다 — 저장 한 번에 갈린다
              durationValue: line.durationValue || null,
              durationUnit: line.durationUnit || null,
              priceBasis: LINE_KIND_PRICE_BASIS[line.kind ?? 'QUANTITY'],
              hoursPerMonth: draft.rateHoursPerMonth ? Number(draft.rateHoursPerMonth) : undefined,
            })
            return (
              <>
                {/* 순서 컨트롤은 줄 맨 앞 — 무엇을 집는지가 분명해야 한다 */}
                <div className={styles.colOrder}>{controls}</div>
                {/*
                  **종류가 먼저다.** 이것이 아래 「수량」·「단가」 라벨을 바꾼다 —
                  「M/M」인지 「대」인지가 정해져야 사람이 무엇을 넣을지 안다.
                */}
                {draft.sections.length > 0 && (
                  <div className={`${styles.field} ${styles.colSection}`}>
                    <label className="label" htmlFor={`ln-sec-${i}`}>{QUOTE.sectionLabel}</label>
                    <select
                      id={`ln-sec-${i}`}
                      className="input-field"
                      value={line.sectionIndex === null || line.sectionIndex === undefined ? '' : String(line.sectionIndex)}
                      disabled={linesLocked}
                      onChange={(e) => setLine(i, {
                        sectionIndex: e.target.value === '' ? null : Number(e.target.value),
                      })}
                    >
                      <option value="">{QUOTE.sectionNone}</option>
                      {draft.sections.map((sec, si) => (
                        <option key={si} value={si}>{sec.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className={`${styles.field} ${styles.colKind}`}>
                  <label className="label" htmlFor={`ln-kind-${i}`}>종류</label>
                  <select
                    id={`ln-kind-${i}`}
                    className="input-field"
                    value={line.kind ?? 'QUANTITY'}
                    disabled={linesLocked}
                    onChange={(e) => {
                      const kind = e.target.value as QuoteLineKind
                      setDraft((d) => ({
                        ...d,
                        lines: d.lines.map((l, j) => (j === i
                          // 단위는 종류가 정하는 기본값으로 —— 사람이 고쳤으면 그대로 둔다
                          ? { ...l, kind, unit: l.unit && l.unit !== LINE_KIND_UNIT[l.kind ?? 'QUANTITY'] ? l.unit : LINE_KIND_UNIT[kind] }
                          : l)),
                      }))
                    }}
                  >
                    {LINE_KIND_ORDER.map((k) => (
                      <option key={k} value={k}>{LINE_KIND_LABEL[k]}</option>
                    ))}
                  </select>
                  <p className={styles.kindHint}>{LINE_KIND_HINT[line.kind ?? 'QUANTITY']}</p>
                </div>

                {/* 공수 줄에서만 «누가» 를 묻는다 — 다른 종류에는 뜻이 없다 */}
                {line.kind === 'EFFORT' && (
                  <div className={`${styles.field} ${styles.colRole}`}>
                    <label className="label" htmlFor={`ln-role-${i}`}>역할</label>
                    <input
                      id={`ln-role-${i}`}
                      className="input-field"
                      value={line.roleLabel ?? ''}
                      disabled={linesLocked}
                      placeholder="예: 백엔드 개발자"
                      onChange={(e) => setDraft((d) => ({
                        ...d,
                        lines: d.lines.map((l, j) => (j === i ? { ...l, roleLabel: e.target.value } : l)),
                      }))}
                    />
                  </div>
                )}

                <div className={`${styles.field} ${styles.colName}`}>
                  <label className="label" htmlFor={`ln-name-${i}`}>{QUOTE.lineName}</label>
                  {/*
                    카탈로그에서 고른다 — 늘어나는 목록이라 검색 모달이 표준이다.
                    value 에 이름을 폴백으로 넣는 이유: 옛 항목은 productId 가 없어
                    id 만 보면 "아직 안 고름"으로 읽히고 품목이 사라진 것처럼 보인다.
                  */}
                  <RecordPickerField
                    id={`ln-name-${i}`}
                    noun="품목"
                    value={line.productId || line.name}
                    valueName={line.name}
                    onChange={(opt) => pickProduct(i, opt)}
                    search={searchProducts}
                    onCreate={(name) => createProduct(i, name)}
                    disabled={linesLocked}
                    placeholder="예: H100 80GB SXM"
                  />
                </div>
                <div className={`${styles.field} ${styles.colSpec}`}>
                  <QuoteLineSpecFields
                    index={i}
                    spec={line.descriptionMd}
                    remark={line.remark}
                    locked={linesLocked}
                    onSpec={(v) => setLine(i, { descriptionMd: v })}
                    onRemark={(v) => setLine(i, { remark: v })}
                  />
                </div>
                {/* 「얼마를 얼마 동안」은 한 질문이라 넷이 한 칸에 선다 — 갈라 두면 기간만 다음 줄로 떨어진다 */}
                <QuoteLineQuantityFields
                  index={i}
                  kind={line.kind ?? 'QUANTITY'}
                  quantity={line.quantity}
                  unit={line.unit}
                  durationValue={line.durationValue ?? ''}
                  durationUnit={line.durationUnit ?? ''}
                  disabled={linesLocked}
                  onChange={(patch) => setLine(i, patch)}
                />
                {/*
                  **공급 기간 — 시간으로 파는 줄에만 선다.**
                  장비 납품 줄에 기간 칸이 서면 쓰지도 않을 것을 매번 지나쳐야 한다.
                  여기서 적은 날짜로 개월과 총 시간을 세어 시간당·월 금액을 낸다.
                */}
                {sellsByTime(line.kind) && (
                  <QuoteLinePeriodFields
                    index={i}
                    startDate={line.startDate ?? ''}
                    endDate={line.endDate ?? ''}
                    disabled={linesLocked}
                    onChange={(patch) => setLine(i, patch)}
                  />
                )}
                <div className={`${styles.field} ${styles.colPrice}`}>
                  <label className="label" htmlFor={`ln-price-${i}`}>{LINE_KIND_PRICE_LABEL[line.kind ?? 'QUANTITY']}</label>
                  <input
                    id={`ln-price-${i}`}
                    className="input-field"
                    inputMode="numeric"
                    value={line.unitPriceMinor}
                    disabled={linesLocked}
                    onChange={(e) => setLine(i, { unitPriceMinor: e.target.value.replace(/[^\d]/g, '') })}
                    placeholder="0"
                  />
                </div>
                <div className={`${styles.field} ${styles.colDisc}`}>
                  <label className="label" htmlFor={`ln-disc-${i}`}>{QUOTE.lineDiscount} %</label>
                  <input
                    id={`ln-disc-${i}`}
                    className="input-field"
                    inputMode="decimal"
                    value={line.discountPercent}
                    disabled={linesLocked}
                    onChange={(e) => setLine(i, { discountPercent: e.target.value })}
                  />
                </div>
                {/*
                  **특별 할인** — 「기본 30% 인데 이번 건은 80%」를 적는 자리.
                  비워 두면 기본 할인만 적용된다. 넣으면 **그 값이 적용 할인율**이고
                  기본 할인은 견적서에서 「원래는 …」의 근거가 된다(곱하지 않는다).
                */}
                <div className={`${styles.field} ${styles.colSpecial}`}>
                  <label className="label" htmlFor={`ln-sdisc-${i}`}>{QUOTE.lineSpecialDiscount} %</label>
                  <input
                    id={`ln-sdisc-${i}`}
                    className="input-field"
                    inputMode="decimal"
                    value={line.specialDiscountPercent ?? ''}
                    disabled={linesLocked}
                    placeholder="없음"
                    onChange={(e) => setLine(i, { specialDiscountPercent: e.target.value })}
                  />
                </div>
                <div className={`${styles.field} ${styles.colTax}`}>
                  <label className="label" htmlFor={`ln-tax-${i}`}>{QUOTE.tax} %</label>
                  <input
                    id={`ln-tax-${i}`}
                    className="input-field"
                    inputMode="decimal"
                    value={line.taxRate}
                    disabled={linesLocked}
                    onChange={(e) => setLine(i, { taxRate: e.target.value })}
                  />
                </div>
                <div className={styles.colTotal}>
                  {/*
                    금액 셋(원가·화살표·최종)을 **한 덩어리로 묶는다**(v0.7.695).

                    예전엔 형제로 나란히 두고 `nowrap` 이라, 특별 할인이 붙어
                    「262,737,262원 → 249,600,399원」이 되면 144px 칸을 넘어
                    **왼쪽으로 112px 흘러나가 부가세 입력칸을 덮었다**(실측 · 사용자 지적).
                    묶어 두면 칸 안에서 접히므로 옆 칸을 침범하지 않는다.
                  */}
                  <span className={styles.lineMoney}>
                    {/* 특별가라면 «원래 얼마였는지»를 함께 보여 준다 — 그게 이 기능의 목적이다 */}
                    {amounts.isSpecial && amounts.baseLineTotalMinor !== amounts.lineTotalMinor && (
                      // 원가와 화살표는 떨어지지 않는다 — 화살표만 다음 줄로 가면 아무것도 안 가리킨다
                      <span className={styles.lineFrom}>
                        <span className={styles.lineWas}>
                          {formatAmount(amounts.baseLineTotalMinor.toString(), draft.currency)}
                        </span>
                        <span className={styles.lineArrow} aria-hidden>→</span>
                      </span>
                    )}
                    <span className={styles.lineTotal}>
                      {formatAmount(amounts.lineTotalMinor.toString(), draft.currency)}
                    </span>
                  </span>
                  {!linesLocked && draft.lines.length > 1 && (
                    <button
                      type="button"
                      className={styles.lineRemove}
                      aria-label={`${line.name || `${i + 1}번`} ${QUOTE.removeLine}`}
                      onClick={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, idx) => idx !== i) }))}
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
                {/*
                  산식은 **저장 전에** 보여야 쓸모가 있다 — 두 축이 곱해졌는지 그 자리에서 본다.
                  단가의 출처(가격 기준, 글 몇째 줄)도 이 줄에 선다. 단가 칸 밑에 두면 그 칸만 길어져
                  둘째 행 입력칸이 어긋나고, 칸 폭으로 늘어난 표식이 빈 입력칸처럼 보였다(실측 2026-10-20).
                */}
                <div className={styles.lineFoot}>
                  <QuoteLineFormula text={lineFormulaText(
                    line,
                    amounts.lineTotalMinor.toString(),
                    (m) => formatAmount(m, draft.currency) ?? m,
                  )} />
                  <LineSource line={line} />
                  <LineTextLink line={line} />
                </div>
              </>
            )
          }}
        </ReorderList>

        <QuoteTotals
          totals={totals}
          currency={draft.currency}
          roundingUnit={draft.roundingUnit}
          roundingMode={draft.roundingMode}
          locked={linesLocked}
          onRoundingChange={(patch) => setDraft((d) => ({
            ...d,
            ...(patch.unit !== undefined ? { roundingUnit: patch.unit } : {}),
            ...(patch.mode !== undefined ? { roundingMode: patch.mode } : {}),
          }))}
          /*
            **시간으로 파는 줄이 하나도 없으면 금액 표시 자리를 안 준다.**
            장비 납품 견적에 「시간당 얼마」를 묻는 칸이 서면 쓰지도 않을 것을 매번 지나쳐야 한다.
          */
          rate={rateApplies ? {
            rateAxisKeys: draft.rateAxisKeys,
            lineNoteKeys: draft.lineNoteKeys,
            totalConvKeys: draft.totalConvKeys,
            rateHoursPerMonth: draft.rateHoursPerMonth,
          } : undefined}
          onRateChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          ratePeriod={sharedPeriod}
          rateHours={sharedHours}
          rateAnyHours={anyHours}
          /* 매입과 견적을 잇는 일은 이 플랜 범위 밖이다 — 지금은 늘 「매입 자료 없음」으로 선다 */
          supplyHoursPerMonth={null}
        />
        {priced.annualMinor > BigInt(0) && (
          <p className={styles.approvalNote}>
            {PRICEBOOK.annual} {formatAmount(priced.annualMinor.toString(), draft.currency)} · 1회 합계에 안 섞여요
          </p>
        )}
        <BudgetFit dealId={dealId} draft={draft} onDraftChange={setDraft} approvalRequired={approval} disabled={Boolean(linesLocked)} />
        <AutoFilledList draft={draft} onDraftChange={setDraft} disabled={Boolean(linesLocked)} />

        {approval && (
          <div className={styles.approvalNote}>{approvalNeeded(DEFAULT_DISCOUNT_APPROVAL_PCT)}</div>
        )}

        {/*
          ── 거래 조건 ──────────────────────────────────────
          관리자가 등록한 것 중에서 **이 견적에 필요한 것만** 고른다.
          한 덩어리로 적어 두면 고객이 자기와 무관한 줄까지 읽는다
          (사용자 지적: 「우리 사업 스타일별로 이 내용이 다 다르거든」).
          조건이 하나도 등록돼 있지 않으면 자리를 만들지 않는다 — 빈 목록은 안내가 아니다.
        */}
        {draft.termLines !== null && (
          <QuoteTermLines
            lines={draft.termLines}
            presets={terms}
            locked={linesLocked}
            onChange={(termLines) => setDraft((d) => ({ ...d, termLines }))}
          />
        )}
        {draft.termLines === null && terms.length > 0 && (
          <QuoteFold title={QUOTE.terms} filled={draft.termIds.length > 0}>
            <ul className={styles.termList}>
              {terms.map((t) => {
                const on = draft.termIds.includes(t.id)
                return (
                  <li key={t.id}>
                    <label className={`${styles.termItem}${on ? ` ${styles.termOn}` : ''}`}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={linesLocked}
                        onChange={(e) => setDraft((d) => ({
                          ...d,
                          // **고른 순서가 인쇄 순서다** — 뺐다 다시 넣으면 맨 뒤로 간다
                          termIds: e.target.checked
                            ? [...d.termIds, t.id]
                            : d.termIds.filter((x) => x !== t.id),
                        }))}
                      />
                      <span className={styles.termBody}>{t.body}</span>
                    </label>
                  </li>
                )
              })}
            </ul>
          </QuoteFold>
        )}

        <QuoteFold title={QUOTE.customerNote} filled={noteToPlain(draft.notesMd) !== ''}>
          {/*
            옛 글자 특기사항은 줄마다 문단으로 열린다 — 그대로 넘기면 편집기가 한 문단으로 뭉친다.
            손대지 않고 저장하면 글자 그대로 남고, 고치면 그때부터 서식 글이 된다.
          */}
          <TiptapEditor
            value={noteToHtml(draft.notesMd)}
            onChange={(html) => setDraft((d) => ({ ...d, notesMd: html }))}
            placeholder={QUOTE.customerNotePlaceholder}
            minHeight={120}
            documentTools
          />
        </QuoteFold>
      </div>
    </NbModal>
  )
}
