// GET  /api/expense/receipts — 본인 영수증 전부 (사용일시 최신순, 거르기는 화면이 한다)
// POST /api/expense/receipts — 정산서 없이 영수증만 저장한다 (목록에 정산서 미생성으로 남음, 중복이면 409)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import type { ReceiptSaveInput } from '@/lib/expense/types'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, listReceipts, readJson, saveReceipts } from '@/lib/expense/service'

export async function GET() {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  try {
    return NextResponse.json({ items: await listReceipts(db, user.id) })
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
    const body = (await readJson(req)) as ReceiptSaveInput
    return NextResponse.json(await saveReceipts(db, user.id, body), { status: 201 })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
