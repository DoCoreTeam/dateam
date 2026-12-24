// 영수증 정산: 영수증 목록 (spec 9.3, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다
import { Suspense } from 'react'
import { Upload } from 'lucide-react'
import { canExport, canWrite } from '@/lib/access/guard'
import { EXPENSE_HREF } from '@/lib/expense/service'
import { EXPENSE_LIST } from '@/lib/terms/expense-list'
import PageHeader from '@/components/ui/PageHeader'
import NbButton from '@/components/ui/nb/NbButton'
import { SkelList } from '@/components/ui/LoadingSkeleton'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import ReceiptsClient from '@/components/expense/receipts/ReceiptsClient'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'

export const dynamic = 'force-dynamic'

export default async function ExpenseReceiptsPage() {
  // 쓰기 판정은 창구와 같은 함수다. 화면은 단추만 끄고 막는 것은 창구다
  const canWriteExpense = await canWrite(EXPENSE_HREF)
  const canExportExpense = await canExport(EXPENSE_HREF)
  return (
    <div>
      <PageHeader
        title={EXPENSE_SCREEN.root}
        description={EXPENSE_SCREEN_DESC.receipts}
        actions={
          <span title={canWriteExpense ? undefined : EXPENSE_LIST.readOnlyNote}>
            <NbButton href="/expense/upload" disabled={!canWriteExpense}>
              <Upload size={16} /> {EXPENSE_SCREEN.upload}
            </NbButton>
          </span>
        }
        below={<ExpenseTabs />}
      />
      {/* 목록 조건을 주소에서 읽으므로(useSearchParams) Suspense 경계 안에 둔다 */}
      <Suspense fallback={<SkelList rows={6} />}>
        <ReceiptsClient canWrite={canWriteExpense} canExport={canExportExpense} />
      </Suspense>
    </div>
  )
}
