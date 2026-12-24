// POST /api/expense/receipts/export — 고른 영수증으로 즉석 정산서(엑셀 또는 묶음)를 내려받는다
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canExport } from '@/lib/access/guard'
import { EXPORT_DENIED } from '@/lib/terms'
import { isUuid } from '@/lib/postgrest-safe'
import type { ReceiptExportInput } from '@/lib/expense/types'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, buildAdHocFiles, fileResponse, readJson } from '@/lib/expense/service'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canExport(EXPENSE_HREF))) return NextResponse.json({ error: EXPORT_DENIED }, { status: 403 })
  try {
    const body = (await readJson(req)) as ReceiptExportInput
    return fileResponse(await buildAdHocFiles(db, user.id, body, isUuid))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
