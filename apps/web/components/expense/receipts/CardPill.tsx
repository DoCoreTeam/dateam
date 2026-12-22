// 카드 구분 표지. 법인은 정보색, 개인은 중립색
import { EXPENSE_CARD_TYPES } from '@/lib/terms/expense'
import { cardTabOf } from './receipt-filter'

export function CardPill({ cardType }: { cardType: string }) {
  const corp = cardTabOf(cardType) === 'corp'
  return (
    <span className={`status-pill ${corp ? 'status-pill-info' : 'status-pill-neutral'}`}>
      {corp ? EXPENSE_CARD_TYPES[0] : EXPENSE_CARD_TYPES[1]}
    </span>
  )
}
