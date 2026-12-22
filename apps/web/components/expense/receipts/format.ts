// 영수증 화면의 숫자와 날짜 표시 (P0191)
import { fmtNumOr } from '@/lib/ui/number-format'

/** 1,234원 */
export function wonText(n: number | null | undefined): string {
  return `${fmtNumOr(n ?? 0, '0')}원`
}

/** 'YYYY.MM.DD.HH:mm:ss' 의 'YYYY.MM.DD' */
export function formatUseDate(useDate: string | null | undefined): string {
  return (useDate ?? '').slice(0, 10)
}
