// PATCH  /api/expense/receipts/{id} — 영수증 칸을 고친다 (준 칸만)
// DELETE /api/expense/receipts/{id} — 영수증을 지운다 (정산서의 마지막 장이면 정산서도)
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canWrite } from '@/lib/access/guard'
import { WRITE_DENIED } from '@/lib/terms'
import { isUuid } from '@/lib/postgrest-safe'
import type { ReceiptPatch } from '@/lib/expense/types'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, deleteReceipt, patchReceipt, readJson } from '@/lib/expense/service'

type Ctx = { params: Promise<{ id: string }> }

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canWrite(EXPENSE_HREF))) return NextResponse.json({ error: WRITE_DENIED }, { status: 403 })
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: EXPENSE_MSG.badId }, { status: 400 })
  try {
    const body = (await readJson(req)) as ReceiptPatch
    return NextResponse.json(await patchReceipt(db, id, body, { userId: user.id }))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canWrite(EXPENSE_HREF))) return NextResponse.json({ error: WRITE_DENIED }, { status: 403 })
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: EXPENSE_MSG.badId }, { status: 400 })
  try {
    await deleteReceipt(db, id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
