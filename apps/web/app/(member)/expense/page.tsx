// 영수증 정산: 정산 현황 (spec 9.1, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다. 데이터는 화면이 /api/expense/* 에서 받는다
import { Upload } from 'lucide-react'
import PageHeader from '@/components/ui/PageHeader'
import NbButton from '@/components/ui/nb/NbButton'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import StatCards from '@/components/expense/dashboard/StatCards'
import RecentSettlements from '@/components/expense/dashboard/RecentSettlements'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'
import styles from '@/components/expense/dashboard/dashboard.module.css'

export const dynamic = 'force-dynamic'

export default function ExpenseDashboardPage() {
  return (
    <div>
      <PageHeader
        title={EXPENSE_SCREEN.root}
        description={EXPENSE_SCREEN_DESC.dashboard}
        actions={
          <NbButton href="/expense/upload">
            <Upload size={16} /> {EXPENSE_SCREEN.upload}
          </NbButton>
        }
        below={<ExpenseTabs />}
      />
      <div className={styles.screen}>
        <StatCards />
        <RecentSettlements />
      </div>
    </div>
  )
}
