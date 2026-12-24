// 영수증 정산: 정산 현황 (spec 9.1, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다. 데이터는 화면이 /api/expense/* 에서 받는다
import { Upload } from 'lucide-react'
import { canExport, canWrite } from '@/lib/access/guard'
import { EXPENSE_HREF } from '@/lib/expense/service'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import PageHeader from '@/components/ui/PageHeader'
import NbButton from '@/components/ui/nb/NbButton'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import StatCards from '@/components/expense/dashboard/StatCards'
import RecentSettlements from '@/components/expense/dashboard/RecentSettlements'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'
import styles from '@/components/expense/dashboard/dashboard.module.css'

export const dynamic = 'force-dynamic'

export default async function ExpenseDashboardPage() {
  // 쓰기 판정은 창구와 같은 함수다. 화면은 단추만 끄고 막는 것은 창구다
  const canWriteExpense = await canWrite(EXPENSE_HREF)
  const canExportExpense = await canExport(EXPENSE_HREF)
  return (
    <div>
      <PageHeader
        title={EXPENSE_SCREEN.root}
        description={EXPENSE_SCREEN_DESC.dashboard}
        actions={
          <span title={canWriteExpense ? undefined : EXPENSE_LIST.readOnlyNote}>
            <NbButton href="/expense/upload" disabled={!canWriteExpense}>
              <Upload size={16} /> {EXPENSE_SCREEN.upload}
            </NbButton>
          </span>
        }
        below={<ExpenseTabs />}
      />
      <div className={styles.screen}>
        <StatCards />
        <RecentSettlements canExport={canExportExpense} canWrite={canWriteExpense} />
      </div>
    </div>
  )
}
