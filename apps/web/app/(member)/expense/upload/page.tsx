// 영수증 정산: 영수증 올리기 (spec 9.2, P0191)
// 접근 권한은 이 묶음의 layout 이 canOpen('/expense') 로 막는다. 읽기와 쓰기는 화면이 /api/expense/* 로 한다
import PageHeader from '@/components/ui/PageHeader'
import ExpenseTabs from '@/components/expense/ExpenseTabs'
import UploadClient from '@/components/expense/upload/UploadClient'
import { EXPENSE_SCREEN, EXPENSE_SCREEN_DESC } from '@/lib/terms/expense'

export const dynamic = 'force-dynamic'

export default function ExpenseUploadPage() {
  return (
    <div>
      <PageHeader title={EXPENSE_SCREEN.root} description={EXPENSE_SCREEN_DESC.upload} below={<ExpenseTabs />} />
      <UploadClient />
    </div>
  )
}
