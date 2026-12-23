// 영수증 정산: 영수증 올리기 (spec 9.2, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다. 읽기와 쓰기는 화면이 /api/expense/* 로 한다
import PageHeader from '@/components/ui/PageHeader'
import { canWrite } from '@/lib/access/guard'
import { EXPENSE_HREF } from '@/lib/expense/service'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import UploadClient from '@/components/expense/upload/UploadClient'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'

export const dynamic = 'force-dynamic'

export default async function ExpenseUploadPage() {
  // 쓰기 판정은 창구와 같은 함수다. 화면은 올리기를 끄고 막는 것은 창구다
  const canWriteExpense = await canWrite(EXPENSE_HREF)
  return (
    <div>
      <PageHeader title={EXPENSE_SCREEN.root} description={EXPENSE_SCREEN_DESC.upload} below={<ExpenseTabs />} />
      <UploadClient canWrite={canWriteExpense} />
    </div>
  )
}
