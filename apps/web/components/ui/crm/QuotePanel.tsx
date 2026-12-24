'use client'

// 딜의 견적 (딜 상세 우측)
//
// **왜 딜 안에 두나**: 견적은 딜의 금액이 어디서 나왔는지에 대한 답이다.
// 따로 메뉴를 만들면 "이 딜의 3,000만원은 무슨 근거지"를 물을 때 화면을 옮겨야 하고,
// 옮기는 순간 사람은 대충 넘어간다.
//
// 상태를 바꾸는 버튼은 **지금 할 수 있는 것만** 보여 준다. 전이 규칙은 서버의
// canTransitQuote 가 판정하므로, 여기서 버튼을 감추는 것은 안전장치가 아니라 안내다.

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Copy, FileText, FileSignature, Plus, Pencil, Trash2, RotateCcw, Upload, Calculator } from 'lucide-react'
import NbButton from '@/components/ui/nb/NbButton'
import NbBadge from '@/components/ui/nb/NbBadge'
import EmptyState from '@/components/ui/EmptyState'
import ErrorState from '@/components/ui/ErrorState'
import AXDotLoader from '@/components/ui/AXDotLoader'
import { kstDateKey, formatKstDateTimeShort } from '@/lib/datetime/kst'
import { quoteStatusMeta } from '@/lib/crm/ui/quote-status'
import { nextVariantLabel } from '@/lib/crm/domain/quote-duplicate-identity'
import { linkWithBack } from '@/lib/crm/nav/back-link'
import { blockedActionLink } from '@/lib/crm/ui/blocked-action-link'
import { formatAmount } from '@/app/(crm)/crm/deals/amount'
import { showsRoundingDiscount } from '@/lib/crm/domain/quote-math'
import {
  ACTION,
  ENTITY,
  createLabel,
  failedTo,
  progress,
  QUOTE, PRICEBOOK, QUOTE_CARD, VARIANT,
} from '@/lib/terms'
import NbModal from '@/components/ui/nb/NbModal'
import QuoteEditorModal, { newQuoteDraft, quoteToDraft, type QuoteDraft } from './QuoteEditorModal'
import { durationFromDealPeriod } from '@/lib/crm/domain/quote-rate'
import type { LineDuration } from './quote-draft-shape'
import QuoteFromFileModal, { type AppendTarget } from './QuoteFromFileModal'
import CostToQuoteModal, { type CostToQuotePick } from './CostToQuoteModal'
import { useAskDialog } from '@/components/ui/useAskDialog'
import { QUOTE_SEND } from '@/lib/terms/quote'
import { CONTRACT_CREATE, CONTRACT_DOC, CONTRACT_MSG, CONTRACT_TEMPLATE } from '@/lib/terms/contract-doc'

/** 계약서 만들기에서 고를 템플릿 — 목록 창구가 주는 것 중 쓰는 칸만 */
interface TemplateChoice { id: string; name: string; isDefault: boolean; currentVersionNo: number | null }
import styles from './quote-panel.module.css'

interface QuoteLine {
  id: string
  descriptionMd?: string | null
  /** 카탈로그의 어느 품목인지. 손으로 적기만 한 옛 항목은 null 이다 */
  productId: string | null
  name: string
  quantity: string
  unit: string | null
  unitPriceMinor: string
  discountPercent: string
  taxRate: string
}

interface Quote {
  id: string
  quoteNo: string
  title: string
  status: string
  currency: string
  validUntil: string | null
  subtotalMinor: string
  discountMinor: string
  taxMinor: string
  totalMinor: string
  discountRate: number
  effectiveDiscountRate?: number
  approvalRequired: boolean
  approvedAt: string | null
  sentAt: string | null
  expired?: boolean
  /** 개정 차수. 1 이면 첫 판 */
  revision?: number
  /** 다른 안의 이름 */
  variantLabel?: string | null
  version: number
  updatedAt: string
  lines?: QuoteLine[]
}

interface Props {
  dealId: string
  dealName: string
  dealCurrency: string | null
  /**
   * 딜의 공급 기간 — **새 품목의 기간 칸에 미리 들어간다.**
   *
   * 딜에 이미 적혀 있는데 견적을 만들 때 사람이 다시 치게 하면, 다시 쳐야 하는 칸은
   * 안 채워지고 금액이 한 달치가 된다(실측 2026-10-06: 날짜 칸을 164줄 중 0줄이 썼다).
   */
  dealStartDate?: string | null
  dealEndDate?: string | null
  /** 견적이 딜 금액을 바꿀 수 있다 — 바뀌면 상세를 다시 읽는다 */
  onChanged?: () => void
}

export default function QuotePanel({
  dealId, dealName, dealCurrency, dealStartDate, dealEndDate, onChanged,
}: Props) {
  /** 딜이 아는 기간. 딱 떨어지면 개월, 아니면 일. 둘 중 하나라도 없으면 null */
  const dealDuration = durationFromDealPeriod(dealStartDate, dealEndDate)
  /*
    **여기서 견적 문서로 나갈 때 «돌아올 곳»을 실어 보낸다.**

    맨 주소로 걸면 도착한 견적 화면은 어디서 왔는지 알 길이 없어 견적 «목록»으로 떨어진다 —
    딜을 보다 견적을 열었는데 뒤로가 낯선 목록이 되는 것이다
    (사용자 지적 2026-09-20: 「뒤로가기는 내가 진입했던 곳으로 가야 맞지 않을까」).

    이름까지 싣는 이유: 도착 화면의 단추가 「← 견적」이 아니라 **「← 그 딜 이름」**이어야
    사용자가 어디로 돌아가는지 «누르기 전에» 안다.
  */
  const here = { path: `/crm/deals/${dealId}`, label: dealName }
  const router = useRouter()
  const { ask, dialog } = useAskDialog()
  const [items, setItems] = useState<Quote[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  /**
   * 「다른 안」 이름을 받는 중인 견적.
   *
   * **`window.prompt` 를 쓰지 않는다.** 브라우저 기본 대화상자는 우리 디자인 밖이고,
   * 페이지의 다른 동작을 통째로 막는다. 물어볼 것이 한 칸이어도 우리 모달을 쓴다.
   */
  const [variantOf, setVariantOf] = useState<Quote | null>(null)
  const [variantLabel, setVariantLabel] = useState('2안')
  const [editing, setEditing] = useState<QuoteDraft | null>(null)
  /**
   * 딜 원가에서 가져오는 중인가.
   *
   * 원가에서 바로 견적을 만들지 않는다 — 고른 결과를 **초안**으로 받아 편집기를 열고,
   * 사람이 단가를 보고 저장한다. 바로 저장하면 「원가 그대로 나간 견적」이 조용히 생긴다.
   */
  const [costing, setCosting] = useState(false)
  /** 템플릿이 둘 이상일 때 고르는 창 */
  const [contractFor, setContractFor] = useState<{ quote: Quote; templates: TemplateChoice[] } | null>(null)
  /**
   * 휴지통은 별도 화면이 아니라 **보기 전환**이다(trash.tsx 와 같은 약속).
   * 지운 것을 찾으러 다른 메뉴로 가게 하면 사람은 지우기를 무서워한다.
   */
  const [trash, setTrash] = useState(false)
  /** 새 견적의 기본 유효기간(일). 설정에서 오고, 서버가 목록과 함께 준다 */
  const [validDays, setValidDays] = useState(30)
  /** 파일에서 가져오는 창이 열려 있나 */
  const [importing, setImporting] = useState(false)
  /** 가져오고 나서 무엇이 됐는지 — 목록 위에 한 줄로 남는다 */
  const [importNote, setImportNote] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      // 저장·삭제 직후에 다시 읽는 경로다 — 캐시를 받으면 방금 한 일이 화면에 안 나타난다
      const res = await fetch(
        `/api/crm/quotes?dealId=${encodeURIComponent(dealId)}${trash ? '&trash=1' : ''}`,
        { cache: 'no-store' },
      )
      const body = await res.json()
      if (!res.ok) { setError(body?.error?.message ?? '견적을 불러오지 못했습니다.'); return }
      setItems(body.items ?? [])
      if (typeof body.defaultValidDays === 'number') setValidDays(body.defaultValidDays)
    } catch {
      setError('견적을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setLoading(false)
    }
  }, [dealId, trash])

  useEffect(() => { void load() }, [load])

  /** 상태 전이·승인 — 실패는 조용히 삼키지 않고 그 자리에 띄운다 */
  const act = async (quote: Quote, path: string, payload: Record<string, unknown>) => {
    setBusyId(quote.id)
    setActionError(null)
    try {
      const res = await fetch(`/api/crm/quotes/${quote.id}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: quote.version, ...payload }),
      })
      const body = await res.json()
      if (!res.ok) {
        setActionError(body?.error?.message ?? '처리하지 못했습니다.')
        return
      }
      await load()
      onChanged?.()
    } catch {
      setActionError('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setBusyId(null)
    }
  }

  /**
   * 보냄 체크 — 요청은 예전 「보냄으로 표시」 단추와 한 글자도 같다(act 를 그대로 부른다).
   * 보낸 견적은 금액을 못 고치니 되돌릴 수 없는 일이라 확인을 받는다.
   */
  const markSent = async (quote: Quote) => {
    /*
      **기준 대조를 먼저 펼친다**(가격 기준). 막을 것이 있으면 보내지 않고 사유를 말하고,
      알릴 것이 있으면 확인창에 함께 싣는다 — 보고 보내면 된다. 보내기 창구도 같은 검사로 다시 막는다.
    */
    let warn = ''
    try {
      const res = await fetch(`/api/crm/quotes/${quote.id}/baseline`, { cache: 'no-store' })
      const body = await res.json()
      const items = (res.ok ? body.items ?? [] : []) as { level: string; message: string }[]
      const block = items.filter((x) => x.level === 'block')
      if (block.length) { setActionError(block.map((x) => x.message).join(' ')); return }
      warn = items.filter((x) => x.level === 'warn').map((x) => x.message).join(' ')
    } catch { /* 대조를 못 읽어도 보내기 창구가 막을 것은 막는다 */ }
    const yes = await ask.confirm({
      title: QUOTE_SEND.confirmTitle(quote.quoteNo),
      body: warn ? `${PRICEBOOK.baselineCheck}: ${warn} ${QUOTE_SEND.confirmBody}` : QUOTE_SEND.confirmBody,
      confirmLabel: QUOTE_SEND.confirm,
    })
    if (yes) await act(quote, '/status', { to: 'SENT' })
  }

  /** 보냄 또는 수락 견적으로 계약서를 만들고 그 화면으로 간다 — 돌아올 곳은 이 딜 */
  const postContract = async (quote: Quote, templateId: string) => {
    setBusyId(quote.id)
    setActionError(null)
    try {
      const res = await fetch('/api/crm/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quoteId: quote.id, templateId }),
      })
      const body = await res.json()
      if (!res.ok) { setActionError(body?.error?.message ?? failedTo(CONTRACT_DOC.entity, '만들지')); return }
      setContractFor(null)
      router.push(linkWithBack(`/crm/contracts/${body.contract.id}`, here))
    } catch {
      setActionError(failedTo(CONTRACT_DOC.entity, '만들지'))
    } finally {
      setBusyId(null)
    }
  }

  /**
   * 템플릿을 정한다. 발행한 것이 하나면 묻지 않고, 둘 이상이면 고르게 한다(기본 템플릿이 맨 앞).
   * 서버의 기본 고르기에만 맡기면 기본으로 정하지 않은 템플릿밖에 없을 때 「템플릿이 없다」고 거짓말한다.
   */
  const createContract = async (quote: Quote) => {
    setBusyId(quote.id)
    setActionError(null)
    let published: TemplateChoice[] = []
    try {
      const res = await fetch('/api/crm/contract-templates', { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok) { setActionError(body?.error?.message ?? failedTo(CONTRACT_TEMPLATE.cardTitle, '불러오지')); return }
      published = ((body.items ?? []) as TemplateChoice[])
        .filter((t) => t.currentVersionNo)
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    } catch {
      setActionError(failedTo(CONTRACT_TEMPLATE.cardTitle, '불러오지'))
      return
    } finally {
      setBusyId(null)
    }
    if (published.length === 0) { setActionError(CONTRACT_MSG.noTemplate); return }
    if (published.length === 1) { await postContract(quote, published[0].id); return }
    setContractFor({ quote, templates: published })
  }

  /**
   * 휴지통으로 보낸다. **되돌릴 수 있으므로 다시 묻지 않는다** —
   * 확인창은 되돌릴 수 없는 일에만 쓴다. 지운 것은 '지운 견적 보기'에서 되살린다.
   */
  const remove = async (quote: Quote) => {
    setBusyId(quote.id)
    setActionError(null)
    try {
      const res = await fetch(`/api/crm/quotes/${quote.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setActionError(body?.error?.message ?? '지우지 못했습니다.')
        return
      }
      await load()
    } catch {
      setActionError('지우지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setBusyId(null)
    }
  }

  /** 수정하려면 항목까지 필요하다 — 목록에는 없으므로 그때 한 건만 더 읽는다 */
  /**
   * 개정본 · 다른 안 만들기.
   *
   * **보낸 견적을 고칠 길이 없어서** 영업은 견적을 처음부터 다시 썼고,
   * 그렇게 만든 것과 보낸 것 사이엔 아무 연결도 없었다 —
   * 나중에 「이게 그 건의 몇 번째지?」를 아무도 답할 수 없었다.
   */
  const duplicate = async (quote: Quote, mode: 'revision' | 'variant', label: string | null) => {
    setActionError(null)
    setBusyId(quote.id)
    try {
      const res = await fetch(`/api/crm/quotes/${quote.id}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, variantLabel: label }),
      })
      const body = await res.json()
      if (!res.ok) { setActionError(body?.error?.message ?? '만들지 못했습니다.'); return }
      await load()
      onChanged?.()
    } catch {
      setActionError('만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setBusyId(null)
      setVariantOf(null)
    }
  }

  const openEdit = async (quote: Quote) => {
    setActionError(null)
    try {
      const res = await fetch(`/api/crm/quotes/${quote.id}`, { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok) { setActionError(body?.error?.message ?? '견적을 불러오지 못했습니다.'); return }
      setEditing(quoteToDraft(body))
    } catch {
      setActionError('견적을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')
    }
  }

  if (loading && items.length === 0) return <AXDotLoader />
  if (error) return <ErrorState message={error} onRetry={() => void load()} />

  return (
    <div className={styles.wrap}>
      {actionError && (
        /* 막힌 안내면 고치러 갈 단추를 같이 단다 — 설정을 찾아 들어가게 두지 않는다 */
        <ErrorState
          message={actionError}
          helpHref={blockedActionLink(actionError)?.href}
          helpLabel={blockedActionLink(actionError)?.label}
        />
      )}
      {/* 무엇이 됐는지 말한다 — 목록만 바뀌면 사람은 몇 건이 들어왔는지 세야 한다 */}
      {importNote && <div className={styles.importNote}>{importNote}</div>}

      {items.length === 0 ? (
        trash ? (
          <EmptyState
            title="삭제한 견적이 없어요"
            description="삭제한 견적은 여기에 남고, 언제든 되돌릴 수 있습니다."
            action={{ label: '견적으로 돌아가기', onClick: () => setTrash(false) }}
          />
        ) : (
          <EmptyState
            title="아직 견적이 없어요"
            description="무엇을 얼마에 제안했는지 적어 두면, 딜 금액의 근거가 남습니다."
            action={{
              label: createLabel(ENTITY.quote.label),
              onClick: () => setEditing(newQuoteDraft(dealName, dealCurrency, validDays, dealDuration)),
            }}
            /*
              **빈 상태에서 특히 필요하다.** 견적이 하나도 없는 딜에서 받은 견적서를
              손으로 옮겨 적는 것이 지금까지의 유일한 길이었다 —
              길이 있는데 첫 화면에 없으면 없는 것과 같다.
            */
            secondary={
              <>
                <button type="button" className={styles.trashToggle} onClick={() => setImporting(true)}>
                  {QUOTE.importByFile}
                </button>
                {/* 견적이 하나도 없는 딜에 원가는 이미 쌓여 있을 수 있다 — 그때가 이 길이 가장 필요한 때다 */}
                <button type="button" className={styles.trashToggle} onClick={() => setCosting(true)}>
                  {QUOTE.fromDealCost}
                </button>
              </>
            }
          />
        )
      ) : (
        <>
          <ul className={styles.list}>
            {items.map((q) => {
              // 기한이 지난 건 서버가 읽는 시점에 판정해 준다 — 말과 색은 SSOT 가 정한다
              const meta = quoteStatusMeta(q)
              const busy = busyId === q.id
              return (
                <li className={styles.item} key={q.id}>
                  <div className={styles.itemTop}>
                    <span className={styles.quoteNo}>{q.quoteNo}</span>
                    {/* 여러 판이 나란히 서므로 목록에서 바로 구분돼야 한다 */}
                    {(q.revision ?? 1) > 1 && <NbBadge status="note">Rev.{q.revision}</NbBadge>}
                    {q.variantLabel && <NbBadge status="note">{q.variantLabel}</NbBadge>}
                    <span className={styles.itemStatus}>
                      <NbBadge status={meta.status}>{meta.label}</NbBadge>
                    </span>
                  </div>
                  <div className={styles.itemTitle}>{q.title}</div>
                  <div className={styles.amount}>{formatAmount(q.totalMinor, q.currency)}</div>
                  <div className={styles.meta}>
                    {q.discountRate > 0 && `할인 ${q.discountRate}% · `}
                    {showsRoundingDiscount(q) && `${QUOTE.discountWithRounding(Math.round(q.effectiveDiscountRate ?? 0))} · `}
                    {q.validUntil ? `${kstDateKey(q.validUntil)}까지` : '기한 없음'}
                    {q.sentAt && ` · ${formatKstDateTimeShort(q.sentAt)} 보냄`}
                  </div>

                  {q.approvalRequired && !q.approvedAt && (
                    <div className={styles.meta} style={{ color: 'var(--warning-text)' }}>
                      할인이 커서 승인이 필요해요.
                    </div>
                  )}

                  <div className={styles.itemActions}>
                    {trash ? (
                      <NbButton variant="ghost" onClick={() => void act(q, '/restore', {})} disabled={busy}>
                        <RotateCcw size={14} /> 되살리기
                      </NbButton>
                    ) : (
                    <>
                    {q.status === 'DRAFT' && (
                      <>
                        <NbButton variant="ghost" onClick={() => void openEdit(q)} disabled={busy}>
                          <Pencil size={14} /> 수정
                        </NbButton>
                        {q.approvalRequired && !q.approvedAt && (
                          <NbButton variant="ghost" onClick={() => void act(q, '/approve', {})} disabled={busy}>
                            할인 승인
                          </NbButton>
                        )}
                        <label className={styles.rateCheck}>
                          <input type="checkbox" checked={false} disabled={busy} onChange={() => void markSent(q)} />
                          {QUOTE_SEND.check}
                        </label>
                      </>
                    )}
                    {q.status === 'SENT' && (
                      <>
                        <NbButton variant="ghost" onClick={() => void act(q, '/status', { to: 'ACCEPTED' })} disabled={busy}>
                          {QUOTE_CARD.accept}
                        </NbButton>
                        <NbButton variant="ghost" onClick={() => void act(q, '/status', { to: 'REJECTED' })} disabled={busy}>
                          {QUOTE_CARD.reject}
                        </NbButton>
                        {q.expired && (
                          <NbButton variant="ghost" onClick={() => void act(q, '/status', { to: 'EXPIRED' })} disabled={busy}>
                            {QUOTE_CARD.expire}
                          </NbButton>
                        )}
                      </>
                    )}
                    {q.status === 'EXPIRED' && (
                      <NbButton variant="ghost" onClick={() => void act(q, '/status', { to: 'DRAFT' })} disabled={busy}>
                        {QUOTE_CARD.reopen}
                      </NbButton>
                    )}
                    {/*
                      **초안에서도 나온다.**

                      앞서는 「고칠 수 없는 견적에만」 두었다 — 초안은 그냥 고치면 되니
                      「수정」과 헷갈린다고 봤다. 그 판단이 틀렸다. **다른 안은 고치는 일이
                      아니라 남겨 두는 일이다.** 조건이 달라 금액이 다른 제안을 나란히 내는
                      것이고, 그 필요는 초안을 쓰는 중에 가장 자주 생긴다 — 1안을 적다가
                      「GPU 넉 대짜리도 같이 드려 보자」가 되는 자리가 거기다
                      (사용자 지시 2026-10-04: 「각각 견적을 따로 만들어도 되고」).

                      초안에서 이 단추가 없으면 영업은 견적을 처음부터 다시 쓰고, 그렇게
                      만든 둘 사이엔 아무 연결도 없어 나중에 「이게 그 건의 몇 번째지?」를
                      아무도 답할 수 없다 — 이 기능이 생긴 이유 그대로다.
                    */}
                    <NbButton variant="ghost" onClick={() => void duplicate(q, 'revision', null)} disabled={busy}>
                      <Copy size={14} /> {VARIANT.revision}
                    </NbButton>
                    <NbButton
                      variant="ghost"
                      onClick={() => { setVariantOf(q); setVariantLabel(nextVariantLabel(items)) }}
                      disabled={busy}
                    >
                      {VARIANT.create}
                    </NbButton>
                    {/* 끝난 견적(수락·거절)은 편집 창을 열지 않는다 — 아래 「견적서」가 그 내용을 보는 자리다 */}
                    {/*
                      고객이 받는 문서. 편집 모달과 **다른 것**이다 —
                      모달은 우리가 숫자를 맞추는 자리이고 이쪽은 나가는 문서다.
                      경로가 없어서 영업이 화면을 캡처해 보내고 있었다.
                    */}
                    {(q.status === 'SENT' || q.status === 'ACCEPTED') && !q.expired && (
                      <NbButton variant="ghost" onClick={() => void createContract(q)} disabled={busy}>
                        <FileSignature size={14} /> {busy ? progress(CONTRACT_DOC.create) : CONTRACT_DOC.create}
                      </NbButton>
                    )}
                    {/* 카드에서 칠한 단추는 이것 하나 — 나가는 문서를 보는 것이 이 카드의 주된 일이다 */}
                    <NbButton href={linkWithBack(`/crm/quotes/${q.id}`, here)}>
                      <FileText size={14} /> {QUOTE.documentTitle}
                    </NbButton>
                    {/* 지우기는 초안에만 — 보낸 견적은 있었던 일의 기록이라 목록에서 치우지 않는다 */}
                    {q.status === 'DRAFT' && (
                      <NbButton variant="ghost" onClick={() => void remove(q)} disabled={busy}>
                        <Trash2 size={14} /> {ACTION.delete}
                      </NbButton>
                    )}
                    </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>

          {!trash && (
            <div className={styles.listFoot}>
              <NbButton variant="ghost" onClick={() => setEditing(newQuoteDraft(dealName, dealCurrency, validDays, dealDuration))}>
                <Plus size={16} /> {createLabel(ENTITY.quote.label)}
              </NbButton>
              <NbButton variant="ghost" onClick={() => setImporting(true)}>
                <Upload size={16} /> {QUOTE.importByFile}
              </NbButton>
              {/*
                **원가에서 오는 길.** 받은 견적서를 원가로 보내는 길은 있었는데
                되돌아오는 길이 없어, 사람이 같은 품목을 편집기에 손으로 다시 적었다.
              */}
              <NbButton variant="ghost" onClick={() => setCosting(true)}>
                <Calculator size={16} /> {QUOTE.fromDealCost}
              </NbButton>
            </div>
          )}
        </>
      )}

      {/* 지운 것을 찾으러 다른 메뉴로 보내지 않는다 — 같은 자리에서 보기만 바꾼다 */}
      <button type="button" className={styles.trashToggle} onClick={() => setTrash((t) => !t)}>
        {trash ? QUOTE_CARD.backToList : QUOTE_CARD.trash}
      </button>

      {/*
        붙일 수 있는 견적은 **초안만**이다. 보낸 견적의 항목은 서버가 못 고치게 막는다 —
        고를 수 있게 해 놓고 서버가 거절하면, 사람은 고르고 나서야 안 된다는 것을 안다.
      */}
      {importing && (
        <QuoteFromFileModal
          dealId={dealId}
          dealCurrency={dealCurrency}
          targets={items
            .filter((q) => q.status === 'DRAFT')
            .map((q): AppendTarget => ({ id: q.id, quoteNo: q.quoteNo, title: q.title, status: q.status }))}
          onClose={() => setImporting(false)}
          onDone={(message) => {
            setImporting(false)
            setImportNote(message)
            void load()
            onChanged?.()
          }}
        />
      )}

      {/*
        **이 창은 저장하지 않는다.** 고른 원가를 초안으로 받아 편집기를 연다 —
        원가에서 바로 견적을 만들면 단가를 아무도 안 보고 나간다.
      */}
      {costing && (
        <CostToQuoteModal
          dealId={dealId}
          dealCurrency={dealCurrency}
          onClose={() => setCosting(false)}
          onPicked={(pick) => {
            setCosting(false)
            setEditing(draftFromCost(pick, dealName, validDays, dealDuration))
            /*
              환산 근거와 마진을 **옮긴 직후 한 줄로** 전한다. 편집기 안에서는 단가만 보이고
              「왜 이 값인가」는 안 보이므로, 그 말을 여기서 남긴다 —
              견적서에 인쇄되는 칸에는 안 적는다(원가가 외화 매입에서 왔다는 사실이 고객에게 간다).
            */
            setImportNote([pick.note, fxNote(pick)].filter(Boolean).join(' '))
          }}
        />
      )}

      {editing && (
        <QuoteEditorModal
          dealId={dealId}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); onChanged?.() }}
        />
      )}

      {/*
        **한 칸을 물어보는 자리도 우리 모달이다.**
        `window.prompt` 는 우리 디자인 밖이고 페이지의 다른 동작을 통째로 막는다.
      */}
      {variantOf && (
        <NbModal
          title={VARIANT.createTitle}
          onClose={() => setVariantOf(null)}
          maxWidth={420}
          footer={
            <div className={styles.variantFoot}>
              <NbButton variant="ghost" onClick={() => setVariantOf(null)} disabled={Boolean(busyId)}>
                {ACTION.cancel}
              </NbButton>
              <NbButton
                onClick={() => void duplicate(variantOf, 'variant', variantLabel.trim() || '다른 안')}
                disabled={Boolean(busyId)}
              >
                {busyId ? progress('만드는') : '만들기'}
              </NbButton>
            </div>
          }
        >
          <div className={styles.variantForm}>
            <label className="label" htmlFor="variant-label">이 안의 이름</label>
            <input
              id="variant-label"
              className="input-field"
              value={variantLabel}
              autoFocus
              placeholder="예: 2안 · 대용량 구성"
              onChange={(e) => setVariantLabel(e.target.value)}
            />
            <p className={styles.variantHint}>
              {variantOf.quoteNo} 의 항목·금액을 그대로 복사해 초안으로 만듭니다.
              앞 견적은 그대로 남아요.
            </p>
          </div>
        </NbModal>
      )}
      {contractFor && (
        <NbModal title={CONTRACT_CREATE.pickTitle} onClose={() => setContractFor(null)} disableClose={Boolean(busyId)}>
          <p className={styles.variantHint}>{CONTRACT_CREATE.pickHint}</p>
          {actionError && <p className={styles.meta} role="alert">{actionError}</p>}
          <ul className={styles.pickList}>
            {contractFor.templates.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className={styles.pickItem}
                  disabled={Boolean(busyId)}
                  onClick={() => void postContract(contractFor.quote, t.id)}
                >
                  <span className={styles.pickName}>{t.name}</span>
                  {t.isDefault && <NbBadge status="note">{CONTRACT_TEMPLATE.defaultBadge}</NbBadge>}
                </button>
              </li>
            ))}
          </ul>
        </NbModal>
      )}
      {dialog}
    </div>
  )
}

/**
 * 고른 원가를 **견적 초안**으로.
 *
 * 새 견적의 기본값(제목·유효기간·절사)은 `newQuoteDraft` 한 곳이 정한다 —
 * 여기서 다시 적으면 그쪽을 고치는 날 이 길만 옛 기본값으로 남는다.
 */
function draftFromCost(
  pick: CostToQuotePick, dealName: string, validDays: number, dealDuration?: LineDuration | null,
): QuoteDraft {
  const base = newQuoteDraft(dealName, pick.currency, validDays, dealDuration)
  return { ...base, currency: pick.currency, lines: pick.lines }
}

/** 환산 근거 한 줄 — 환산한 것이 없으면 빈 말을 하지 않는다 */
function fxNote(pick: CostToQuotePick): string {
  if (!pick.fxRate) return ''
  const rate = Number(pick.fxRate).toLocaleString('ko-KR')
  return `환산 환율 ${rate}원${pick.fxDate ? ` (${pick.fxDate} 매매기준율)` : ''} 기준입니다.`
}
