// GET /api/expense/settlements/{id}/zip-export — 정산서 묶음(엑셀과 영수증 이미지)을 내려받는다
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { canOpen, canExport } from '@/lib/access/guard'
import { EXPORT_DENIED } from '@/lib/terms'
import { isUuid } from '@/lib/postgrest-safe'
import { asExpenseDb, EXPENSE_HREF, EXPENSE_MSG, expenseErrorResponse, buildSettlementFiles, fileResponse } from '@/lib/expense/service'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = asExpenseDb(await createClient())
  const { data: { user } } = await db.auth.getUser()
  if (!user) return NextResponse.json({ error: EXPENSE_MSG.unauthorized }, { status: 401 })
  if (!(await canOpen(EXPENSE_HREF))) return NextResponse.json({ error: EXPENSE_MSG.openDenied }, { status: 403 })
  if (!(await canExport(EXPENSE_HREF))) return NextResponse.json({ error: EXPORT_DENIED }, { status: 403 })
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: EXPENSE_MSG.badId }, { status: 400 })
  try {
    return fileResponse(await buildSettlementFiles(db, id, 'zip'))
  } catch (e) {
    return expenseErrorResponse(e)
  }
}
