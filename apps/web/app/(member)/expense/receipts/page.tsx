// 영수증 정산: 영수증 목록 (spec 9.3, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다
import { Suspense } from 'react'
import { Upload } from 'lucide-react'
import PageHeader from '@/components/ui/PageHeader'
import NbButton from '@/components/ui/nb/NbButton'
import { SkelList } from '@/components/ui/LoadingSkeleton'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import ReceiptsClient from '@/components/expense/receipts/ReceiptsClient'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'

export const dynamic = 'force-dynamic'

export default function ExpenseReceiptsPage() {
  return (
    <div>
      <PageHeader
        title={EXPENSE_SCREEN.root}
        description={EXPENSE_SCREEN_DESC.receipts}
        actions={
          <NbButton href="/expense/upload">
            <Upload size={16} /> {EXPENSE_SCREEN.upload}
          </NbButton>
        }
        below={<ExpenseTabs />}
      />
      {/* 목록 조건을 주소에서 읽으므로(useSearchParams) Suspense 경계 안에 둔다 */}
      <Suspense fallback={<SkelList rows={6} />}>
        <ReceiptsClient />
      </Suspense>
    </div>
  )
}
