'use client'

// 영수증 정산 세 화면(정산 현황, 영수증 올리기, 영수증 목록) 사이의 이동 탭
// PageHeader 의 below 에 넣는다 (화면 간 이동 탭은 제목 아래, screen-standard)
// '/expense' 는 다른 두 경로의 앞부분이라 경로 비교로는 활성을 못 가른다, 그래서 activeId 를 직접 정한다

import { usePathname } from 'next/navigation'
import SegmentedTabs, { type SegmentedTab } from '@/components/ui/SegmentedTabs'
import { EXPENSE_SCREEN, EXPENSE_TAB_SUB } from '@/lib/terms/expense'
import { EXPENSE_TABS_LABEL } from '@/lib/terms/expense-list'

const TABS: SegmentedTab[] = [
  { id: 'dashboard', label: EXPENSE_SCREEN.dashboard, sub: EXPENSE_TAB_SUB.dashboard, href: '/expense' },
  { id: 'upload', label: EXPENSE_SCREEN.upload, sub: EXPENSE_TAB_SUB.upload, href: '/expense/upload' },
  { id: 'receipts', label: EXPENSE_SCREEN.receipts, sub: EXPENSE_TAB_SUB.receipts, href: '/expense/receipts' },
]

function activeOf(pathname: string): string {
  if (pathname.startsWith('/expense/upload')) return 'upload'
  if (pathname.startsWith('/expense/receipts')) return 'receipts'
  return 'dashboard'
}

export default function ExpenseTabs() {
  const pathname = usePathname() ?? '/expense'
  return <SegmentedTabs tabs={TABS} ariaLabel={EXPENSE_TABS_LABEL} activeId={activeOf(pathname)} />
}
