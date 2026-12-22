// GET /api/expense/stats — 영수증 건수와 합계 (법인 개인, 이번 달)
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen } from '@/lib/access/guard'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, expenseStats } from '@/lib/expense/service'

export async function GET() {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  try {
    return NextResponse.json(await expenseStats(db))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
