// GET /api/expense/receipts — 본인 영수증 전부 (사용일시 최신순, 거르기는 화면이 한다)
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen } from '@/lib/access/guard'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, listReceipts } from '@/lib/expense/service'

export async function GET() {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  try {
    return NextResponse.json({ items: await listReceipts(db) })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
