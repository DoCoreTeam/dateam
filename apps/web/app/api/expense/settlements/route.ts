// GET  /api/expense/settlements?limit= — 최근 정산서 목록
// POST /api/expense/settlements — 검토한 영수증으로 정산서를 만든다 (중복이면 409)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import type { SettlementCreateInput } from '@/lib/expense/types'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, createSettlement, listSettlements, readJson } from '@/lib/expense/service'

export async function GET(req: NextRequest) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  try {
    const items = await listSettlements(db, req.nextUrl.searchParams.get('limit'))
    return NextResponse.json({ items })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}

export async function POST(req: NextRequest) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canWrite(EXPENSE_HREF))) return NextResponse.json({ error: WRITE_DENIED }, { status: 403 })
  try {
    const body = (await readJson(req)) as SettlementCreateInput
    return NextResponse.json(await createSettlement(db, user.id, body), { status: 201 })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
