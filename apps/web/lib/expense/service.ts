import 'server-only'

// 영수증 정산 도메인 처리 — 창구(app/api/expense/**)가 부르는 한 자리 (P0191 I05)
//
// 모든 질의는 로그인한 사람의 RLS 클라이언트(createClient)로만 한다. 표 세 개의 정책이
// user_id = auth.uid() 라 남의 행은 읽히지도 써지지도 않는다. 서비스롤은 여기서 안 쓴다.
// 원본 동작은 DARA 명세 2절(Settlements), 3절(중복), 6절(정산서)을 옮겼고, 12절의 원본 버그는 고쳤다
//   - 사용자 구분: user_id 로 가른다 (12-1)
//   - 파일명 라벨: 영수증 중 하나라도 법인카드면 '법인' (12-2)
//   - 통계: 영수증 card_type 기준, 이번 달은 KST 사용일시 기준 (12-3)
//   - 교통비 분류: transport_from/to 를 영수증 행에 저장해 즉석 생성에도 쓴다 (12-4)
//
// 보안 (LOOP.md 7절)
//   ① 새 데이터를 저장하나 — 예, expense_settlements · expense_receipts 에 본인 행만
//   ② 새 창구를 여나 — 예, 창구는 각 route.ts 가 getUser 와 canOpen/canWrite/canExport 를 먼저 본다
//   ③ 밖에서 온 값을 다루나 — 예, 본문은 여기서 형과 길이를 본다. 이미지 해시와 id 는 형식을 본다

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildSettlementWorkbook, buildSettlementZip, entryBaseName, excelEntryName, zipEntryPaths, type ExcelRecord } from './excel.ts'
import { readReceiptImage } from './storage.ts'
import { ExpenseUserError, scanReceipt } from './ocr.ts'
import {
  type CardType,
  DEFAULT_NATIONAL_PROJECT,
  cardLabel,
  classifyCategory,
  isCorpCard,
  contentKey,
  extForMime,
  generateRenamedFilenames,
  newFileId,
  normalizeDateTime,
  sanitizeUserName,
  settlementFileNames,
} from './rules.ts'
import {
  CARD_TYPES, CORP_CARD, EXPENSE_MSG, ExpenseConflict, ExpenseError, IMAGE_HASH_RE, PERSONAL_CARD,
  RECEIPT_COLS, RECEIPT_WITH_SETTLEMENT, SETTLEMENT_COLS,
  attachShortfallError, checkSavedForSettlement, chunks, hashesBySettlement, num, ownerNameOf, readExportInput, readPatch, readSettlementInput,
  readSettlementRequest, retryFailedOnce, rollbackError, settlementOf, toReceiptRow, toSettlementSummary,
  type CleanReceipt, type CleanSettlementInput, type ReceiptDbRow, type SettlementDbRow,
} from './service-shape.ts'
import type {
  DuplicateReceipt,
  ExpenseStats,
  ReceiptExportInput,
  ReceiptInput,
  ReceiptPatch,
  ReceiptRow,
  ReceiptSaveResult,
  ReceiptScanResult,
  SettlementConflict,
  SettlementCreateInput,
  SettlementCreateResult,
  SettlementSummary,
} from './types.ts'

/** 이 모듈이 받는 클라이언트. 표가 생성 타입에 아직 없어 제네릭 없이 받는다 */
export type ExpenseDb = SupabaseClient

/** 세션 클라이언트를 이 모듈의 꼴로 받는다 (생성 타입에 expense_* 표가 없어서) */
export function asExpenseDb(client: unknown): ExpenseDb {
  return client as ExpenseDb
}

/** 접근 판정에 넘기는 표면 주소 */
export const EXPENSE_HREF = '/expense'

const SETTLEMENTS = 'expense_settlements'
const RECEIPTS = 'expense_receipts'
const CACHE = 'expense_ocr_cache'

/** 이미 정산한 영수증과 같을 때 붙이는 말 (명세 2 OCR 6) */
const SAVED_DUPLICATE = '저장된 정산 내역'
/** 즉석 생성에서 세션 이름이 없을 때 (명세 6.4) */
const FALLBACK_USER = '사용자'

const PAGE = 1000
const DEFAULT_LIST_LIMIT = 10
const MAX_LIST_LIMIT = 100
const FILE_ID_RETRIES = 3
/** 묶음 만들 때 드라이브에서 동시에 읽는 이미지 수 */
const IMAGE_READ_CONCURRENCY = 5
const KST_OFFSET_MS = 9 * 60 * 60 * 1000

export { EXPENSE_MSG, ExpenseConflict, ExpenseError, IMAGE_HASH_RE }

/** AI 한도(분당 또는 하루)에 걸려 판독을 안 보낸 것. 429 와 함께 사유와 풀리는 시각을 싣는다 (I04f) */
export class ExpenseBudgetError extends ExpenseError {
  constructor(message: string, readonly reason: 'daily' | 'per_minute', readonly retryAt: string) {
    super(429, message)
  }
}

/** 한도 거절 응답 본문. 웹과 CLI 가 같은 모양을 받는다, 사유와 시각만 싣고 내부 정보는 안 싣는다 */
export interface ExpenseBudgetBody { error: string; reason: 'daily' | 'per_minute'; retryAt: string }

/** Retry-After 머리에 넣을 초. 시각을 못 읽으면 60초 */
function retryAfterSeconds(retryAt: string, now: number = Date.now()): number {
  const at = Date.parse(retryAt)
  return Number.isFinite(at) ? Math.max(1, Math.ceil((at - now) / 1000)) : 60
}

/** 창구가 던진 것을 응답으로 바꾼다, 모르는 오류의 내부 사정은 로그로만 */
export function expenseErrorResponse(e: unknown): NextResponse {
  if (e instanceof ExpenseConflict) return NextResponse.json(e.body, { status: 409 })
  if (e instanceof ExpenseBudgetError) {
    const body: ExpenseBudgetBody = { error: e.message, reason: e.reason, retryAt: e.retryAt }
    // Retry-After 는 분당일 때만 싣는다. CLI(packages/teamda-cli http.ts)가 그 머리를 보고 기다렸다 다시 보내는데,
    // 하루 한도는 기다려도 오늘 안에 안 풀리므로 머리를 빼 오래 붙잡지 않게 한다 (시각은 본문 retryAt 에 있다)
    const headers: Record<string, string> = e.reason === 'per_minute' ? { 'Retry-After': String(retryAfterSeconds(e.retryAt)) } : {}
    return NextResponse.json(body, { status: 429, headers })
  }
  if (e instanceof ExpenseError) return NextResponse.json({ error: e.message }, { status: e.status })
  console.error('[expense] 처리 실패:', e)
  return NextResponse.json({ error: EXPENSE_MSG.internal }, { status: 500 })
}

/** 본문 JSON 읽기, 깨졌으면 400 */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    throw new ExpenseError(400, EXPENSE_MSG.badJson)
  }
}

// ── 공통 읽기 ───────────────────────────────────────────

/** PostgREST 한 번 상한(1000행)을 넘어도 끝까지 읽는다 */
async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as T[]
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
}

/** 원본이 드라이브에 있는 이미지 해시 집합 */
async function hashesWithImage(db: ExpenseDb, hashes: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  const unique = [...new Set(hashes.filter(Boolean))]
  for (const part of chunks(unique)) {
    const { data, error } = await db.from(CACHE).select('image_hash').in('image_hash', part).not('drive_file_id', 'is', null)
    if (error) throw new Error(error.message)
    for (const row of (data ?? []) as { image_hash: string }[]) found.add(row.image_hash)
  }
  return found
}

interface CacheInfo {
  driveFileId: string | null
  mimeType: string
}

async function cacheInfo(db: ExpenseDb, hashes: string[]): Promise<Map<string, CacheInfo>> {
  const map = new Map<string, CacheInfo>()
  const unique = [...new Set(hashes.filter(Boolean))]
  for (const part of chunks(unique)) {
    const { data, error } = await db.from(CACHE).select('image_hash, drive_file_id, mime_type').in('image_hash', part)
    if (error) throw new Error(error.message)
    for (const row of (data ?? []) as { image_hash: string; drive_file_id: string | null; mime_type: string }[]) {
      map.set(row.image_hash, { driveFileId: row.drive_file_id, mimeType: row.mime_type })
    }
  }
  return map
}

/** 로그인한 사람의 이름, 정산서와 파일 이름에 쓴다 (화면이 보내는 이름은 안 믿는다) */
export async function currentUserName(db: ExpenseDb, userId: string): Promise<string> {
  const { data } = await db.from('profiles').select('name').eq('id', userId).maybeSingle()
  const name = ((data as { name?: string | null } | null)?.name ?? '').trim()
  return name || FALLBACK_USER
}

/**
 * 정산서 없는 영수증에 붙일 이름. 정산서가 든 행이 있으면 그 이름, 없으면 로그인한 사람의 프로필 이름
 * userId 는 창구가 getUser 로 확인한 본인 id 다, 여기서 getUser 를 또 부르지 않는다 (요청당 한 번)
 */
async function ownNameFor(db: ExpenseDb, rows: readonly ReceiptDbRow[], userId: string): Promise<string> {
  if (rows.every((r) => r.settlement_id)) return ''
  return ownerNameOf(rows) || currentUserName(db, userId)
}

async function imageBytes(info: CacheInfo | undefined): Promise<Buffer | null> {
  if (!info?.driveFileId) return null
  const got = await readReceiptImage(info.driveFileId)
  return got?.bytes ?? null
}

// ── OCR ─────────────────────────────────────────────────

/** 이미 정산한 영수증과 같으면 '저장된 정산 내역' (명세 2 OCR 6) */
async function savedDuplicateOf(db: ExpenseDb, imageHash: string, key: string): Promise<string | null> {
  const ors = [`image_hash.eq.${imageHash}`]
  if (key) ors.push(`content_key.eq."${key.replace(/"/g, '')}"`)
  const { data, error } = await db.from(RECEIPTS).select('id').or(ors.join(',')).limit(1)
  if (error) throw new Error(error.message)
  return (data ?? []).length > 0 ? SAVED_DUPLICATE : null
}

/**
 * 영수증 한 장을 읽는다. 원본은 드라이브, 결과는 사용자별 캐시.
 * fresh 면 저장된 판독을 건너뛰고 다시 읽어 본인 캐시를 덮는다 (웹과 CLI 가 같은 창구 ?fresh=1 로 부른다)
 */
export async function scanForUser(
  db: ExpenseDb,
  userId: string,
  file: { fileName: string; mimeType: string; bytes: Buffer },
  opts: { fresh?: boolean } = {},
): Promise<ReceiptScanResult> {
  const userName = await currentUserName(db, userId)
  let r
  try {
    r = await scanReceipt({
      db, userId, userName, fileName: file.fileName, mimeType: file.mimeType, bytes: file.bytes, fresh: opts.fresh === true,
    })
  } catch (e) {
    // ocr.ts 가 사람에게 보이려고 던진 것(ExpenseUserError)만 그 말 그대로 400 으로 돌려준다
    // 그 밖의 오류(DB 드라이브 내부 사정)는 expenseErrorResponse 가 로그만 남기고 일반 문장 500 으로 바꾼다
    // AI 한도(분당 하루)에 걸린 것은 429 와 사유와 풀리는 시각으로 돌려 화면과 CLI 가 기다릴지 고르게 한다
    if (e instanceof ExpenseUserError && e.message) {
      const b = e.budget
      if (b && b.reason !== 'disabled') throw new ExpenseBudgetError(e.message, b.reason, b.retryAtIso)
      throw new ExpenseError(400, e.message)
    }
    throw e
  }
  const key = contentKey(r.useDate, r.totalAmount, r.businessNumber)
  return {
    filename: file.fileName,
    useDate: r.useDate,
    vendorName: r.vendorName,
    businessNumber: r.businessNumber,
    totalAmount: r.totalAmount,
    vat: r.vat,
    serviceCharge: r.serviceCharge,
    vatCalculated: r.vatCalculated,
    cardType: r.cardType,
    cardNumber: r.cardNumber,
    transportFrom: r.transportFrom,
    transportTo: r.transportTo,
    imageHash: r.imageHash,
    duplicateOf: await savedDuplicateOf(db, r.imageHash, key),
    cached: r.cached,
  }
}

/** 본인 원본 이미지. 캐시 행이 RLS 로 본인 것일 때만 드라이브에서 읽는다 */
export async function findImage(db: ExpenseDb, hash: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
  if (!IMAGE_HASH_RE.test(hash)) throw new ExpenseError(400, EXPENSE_MSG.badHash)
  const { data, error } = await db.from(CACHE).select('drive_file_id, mime_type').eq('image_hash', hash).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { drive_file_id: string | null; mime_type: string } | null
  if (!row?.drive_file_id) return null
  const got = await readReceiptImage(row.drive_file_id)
  if (!got) return null
  return { bytes: got.bytes, mimeType: row.mime_type || got.mimeType || 'application/octet-stream' }
}

// ── 영수증 목록 · 고치기 · 지우기 ─────────────────────────

/** 본인 영수증 전부, 사용일시 최신순. 거르기는 화면이 한다 (DARA 와 같다) */
export async function listReceipts(db: ExpenseDb, userId: string): Promise<ReceiptRow[]> {
  const rows = await readAll<ReceiptDbRow>((from, to) =>
    db.from(RECEIPTS).select(RECEIPT_WITH_SETTLEMENT)
      .order('use_date', { ascending: false }).order('id', { ascending: true }).range(from, to),
  )
  const withImage = await hashesWithImage(db, rows.map((r) => r.image_hash ?? ''))
  const ownName = await ownNameFor(db, rows, userId)
  return rows.map((r) => toReceiptRow(r, withImage, ownName))
}

async function getReceiptDbRow(db: ExpenseDb, id: string): Promise<ReceiptDbRow> {
  const { data, error } = await db.from(RECEIPTS).select(RECEIPT_WITH_SETTLEMENT).eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new ExpenseError(404, EXPENSE_MSG.notFoundReceipt)
  return data as unknown as ReceiptDbRow
}

async function receiptRowById(db: ExpenseDb, userId: string, id: string): Promise<ReceiptRow> {
  const r = await getReceiptDbRow(db, id)
  const withImage = await hashesWithImage(db, r.image_hash ? [r.image_hash] : [])
  return toReceiptRow(r, withImage, await ownNameFor(db, [r], userId))
}

/** 준 칸만 고친다. 날짜 총액 사업자번호가 바뀌면 내용 키를 다시 만든다 (명세 2 PATCH) */
/** who.userId 는 창구가 getUser 로 확인한 본인 id. 영수증 id 와 헷갈리지 않게 이름 붙은 칸으로 받는다 */
export async function patchReceipt(db: ExpenseDb, id: string, raw: unknown, who: { userId: string }): Promise<ReceiptRow> {
  const p = readPatch(raw)
  const cur = await getReceiptDbRow(db, id)
  const update: Record<string, unknown> = {}
  if (p.vendorName !== undefined) update.vendor_name = p.vendorName
  if (p.totalAmount !== undefined) update.total_amount = p.totalAmount
  if (p.vat !== undefined) update.vat = p.vat
  if (p.serviceCharge !== undefined) update.service_charge = p.serviceCharge
  if (p.useDate !== undefined) update.use_date = p.useDate
  if (p.businessNumber !== undefined) update.business_number = p.businessNumber
  if (p.cardType !== undefined) update.card_type = p.cardType
  // 카드번호는 이 영수증에만 건다. DARA 는 정산서의 영수증 전부에 퍼뜨려 한 장을 고치면 남의 카드번호까지 바뀌었다
  if (p.cardNumber !== undefined) update.card_number = p.cardNumber
  if (p.expenseDetail !== undefined) update.expense_detail = p.expenseDetail
  if (p.attendees !== undefined) update.attendees = p.attendees
  if (p.nationalProject !== undefined) update.national_project = p.nationalProject || DEFAULT_NATIONAL_PROJECT
  if (p.useDate !== undefined || p.totalAmount !== undefined || p.businessNumber !== undefined) {
    const key = contentKey(
      p.useDate ?? cur.use_date,
      p.totalAmount ?? num(cur.total_amount),
      p.businessNumber ?? cur.business_number,
    )
    update.content_key = key || null
  }
  if (Object.keys(update).length > 0) {
    const { error } = await db.from(RECEIPTS).update(update).eq('id', id)
    if (error) throw new Error(error.message)
  }
  return receiptRowById(db, who.userId, id)
}

/** 영수증 한 장을 지운다. 정산서의 마지막 영수증이면 정산서도 지운다, 정산서 없는 영수증은 그 한 장만 */
export async function deleteReceipt(db: ExpenseDb, id: string): Promise<void> {
  const cur = await getReceiptDbRow(db, id)
  const { error } = await db.from(RECEIPTS).delete().eq('id', id)
  if (error) throw new Error(error.message)
  // eq('settlement_id', null) 은 아무것도 못 세어 0 이 되고, 그 뒤 정산서 지우기까지 간다. 그 전에 끝낸다
  if (!cur.settlement_id) return
  const { count, error: countError } = await db
    .from(RECEIPTS).select('id', { count: 'exact', head: true }).eq('settlement_id', cur.settlement_id)
  if (countError) throw new Error(countError.message)
  if ((count ?? 0) === 0) {
    const { error: delError } = await db.from(SETTLEMENTS).delete().eq('id', cur.settlement_id)
    if (delError) throw new Error(delError.message)
    return
  }
  const { error: upError } = await db.from(SETTLEMENTS).update({ total_receipts: count }).eq('id', cur.settlement_id)
  if (upError) throw new Error(upError.message)
}

// ── 정산서 만들기 ───────────────────────────────────────

/** 요청 안 중복과 이미 저장된 중복 (명세 3, DARA _find_duplicate_receipts) */
async function findDuplicateReceipts(db: ExpenseDb, receipts: CleanReceipt[]): Promise<DuplicateReceipt[]> {
  const marks = receipts.map((r) => ({ hash: r.imageHash ?? '', key: contentKey(r.useDate, r.totalAmount, r.businessNumber) }))
  const hashes = [...new Set(marks.map((m) => m.hash).filter(Boolean))]
  const keys = [...new Set(marks.map((m) => m.key).filter(Boolean))]

  const savedHash = new Map<string, string>()
  const savedKey = new Map<string, string>()
  const remember = (rows: { image_hash: string | null; content_key: string | null; renamed_filename: string }[]) => {
    for (const row of rows) {
      if (row.image_hash && !savedHash.has(row.image_hash)) savedHash.set(row.image_hash, row.renamed_filename)
      if (row.content_key && !savedKey.has(row.content_key)) savedKey.set(row.content_key, row.renamed_filename)
    }
  }
  for (const part of chunks(hashes)) {
    const { data, error } = await db.from(RECEIPTS).select('image_hash, content_key, renamed_filename').in('image_hash', part)
    if (error) throw new Error(error.message)
    remember((data ?? []) as never)
  }
  for (const part of chunks(keys)) {
    const { data, error } = await db.from(RECEIPTS).select('image_hash, content_key, renamed_filename').in('content_key', part)
    if (error) throw new Error(error.message)
    remember((data ?? []) as never)
  }

  const conflicts: DuplicateReceipt[] = []
  const seen = new Map<string, string>()
  receipts.forEach((rec, index) => {
    const { hash, key } = marks[index]
    const own = [hash, key].filter(Boolean)
    if (own.length === 0) return
    const priorMark = own.find((m) => seen.has(m))
    const base = { index, filename: rec.originalFilename, vendorName: rec.vendorName }
    if (priorMark !== undefined) {
      conflicts.push({
        ...base, reason: 'in_request', duplicateOf: seen.get(priorMark) ?? '',
        matchedBy: hash && seen.has(hash) ? 'image' : 'content',
      })
    } else {
      const byHash = hash ? savedHash.get(hash) : undefined
      const byKey = key ? savedKey.get(key) : undefined
      const savedAs = byHash ?? byKey
      if (savedAs !== undefined) {
        conflicts.push({
          ...base, reason: 'already_saved', duplicateOf: savedAs || SAVED_DUPLICATE,
          matchedBy: byHash !== undefined ? 'image' : 'content',
        })
      }
    }
    for (const m of own) if (!seen.has(m)) seen.set(m, rec.originalFilename)
  })
  return conflicts
}

/** 같은 영수증 묶음으로 이미 만든 정산서 (명세 2 Settlements 2) */
async function findSameSettlement(db: ExpenseDb, receipts: CleanReceipt[]): Promise<SettlementDbRow | null> {
  if (receipts.some((r) => !r.imageHash)) return null
  const hashes = new Set(receipts.map((r) => r.imageHash as string))
  if (hashes.size !== receipts.length) return null
  const found: { settlement_id: string | null; image_hash: string | null }[] = []
  for (const part of chunks([...hashes])) {
    const { data, error } = await db.from(RECEIPTS).select('settlement_id, image_hash').in('image_hash', part)
    if (error) throw new Error(error.message)
    found.push(...((data ?? []) as typeof found))
  }
  // 정산서 없는 영수증은 「같은 정산서」 후보가 아니다 (null 을 한 정산서처럼 묶지 않는다)
  const bySettlement = hashesBySettlement(found)
  const candidates = [...bySettlement.entries()].filter(([, set]) => set.size === hashes.size).map(([id]) => id)
  for (const id of candidates) {
    const { count } = await db.from(RECEIPTS).select('id', { count: 'exact', head: true }).eq('settlement_id', id)
    if (count !== receipts.length) continue
    const { data } = await db.from(SETTLEMENTS).select(SETTLEMENT_COLS).eq('id', id).maybeSingle()
    if (data) return data as unknown as SettlementDbRow
  }
  return null
}

async function insertSettlementRow(
  db: ExpenseDb,
  row: Omit<SettlementDbRow, 'id' | 'created_at' | 'file_id' | 'excel_filename' | 'zip_filename'> & { user_id: string },
  userName: string,
  label: '법인' | '개인',
): Promise<SettlementDbRow> {
  for (let attempt = 0; attempt < FILE_ID_RETRIES; attempt++) {
    const fileId = newFileId()
    const names = settlementFileNames(userName, label, fileId)
    const { data, error } = await db.from(SETTLEMENTS)
      .insert({ ...row, file_id: fileId, excel_filename: names.excel, zip_filename: names.zip })
      .select(SETTLEMENT_COLS).single()
    if (!error && data) return data as unknown as SettlementDbRow
    // file_id 가 겹치면(23505) 새 id 로 다시
    if (error?.code !== '23505') throw new Error(error?.message ?? 'insert failed')
  }
  throw new Error('file_id 충돌이 반복됨')
}

/** 파일 이름에 쓸 로그인한 사람 이름, 쓸 수 없는 글자뿐이면 400 */
async function settlementUserName(db: ExpenseDb, userId: string): Promise<string> {
  try {
    return sanitizeUserName(await currentUserName(db, userId))
  } catch (e) {
    throw new ExpenseError(400, e instanceof Error ? e.message : EXPENSE_MSG.internal)
  }
}

/** 영수증 바뀐 이름. 날짜별 번호는 넘긴 묶음 안에서 매긴다 */
async function renamedFor(
  db: ExpenseDb,
  list: { useDate: string; originalFilename: string; imageHash: string | null }[],
  userName: string,
): Promise<string[]> {
  const cache = await cacheInfo(db, list.map((r) => r.imageHash ?? ''))
  return generateRenamedFilenames(
    list.map((r) => ({
      useDate: r.useDate,
      originalFilename: r.originalFilename,
      ext: r.imageHash && cache.get(r.imageHash) ? extForMime(cache.get(r.imageHash)?.mimeType ?? '') : 'png',
    })),
    userName,
  )
}

/** 넣을 영수증 행. settlementId 가 null 이면 정산서 없이 저장한다 */
function receiptInsertRows(userId: string, settlementId: string | null, input: CleanSettlementInput, renamed: string[]) {
  return input.receipts.map((r, i) => {
    const key = contentKey(r.useDate, r.totalAmount, r.businessNumber)
    return {
      user_id: userId,
      settlement_id: settlementId,
      original_filename: r.originalFilename,
      renamed_filename: renamed[i],
      use_date: r.useDate,
      vendor_name: r.vendorName,
      business_number: r.businessNumber,
      total_amount: r.totalAmount,
      vat: r.vat,
      service_charge: r.serviceCharge,
      vat_calculated: r.vatCalculated,
      card_type: r.cardType,
      card_number: r.cardNumber || input.cardNumber,
      transport_from: r.transportFrom,
      transport_to: r.transportTo,
      image_hash: r.imageHash,
      content_key: key || null,
      expense_detail: r.expenseDetail || input.expenseDetail,
      attendees: r.attendees || input.attendees,
      national_project: r.nationalProject || input.nationalProject || DEFAULT_NATIONAL_PROJECT,
    }
  })
}

/** 저장된 영수증과 겹치면 409 (정산서가 있든 없든 본다) */
async function assertNoDuplicateReceipts(db: ExpenseDb, receipts: CleanReceipt[]): Promise<void> {
  const duplicates = await findDuplicateReceipts(db, receipts)
  if (duplicates.length > 0) {
    throw new ExpenseConflict({ code: 'DUPLICATE_RECEIPTS', duplicates, error: EXPENSE_MSG.dupReceipts(duplicates.length) })
  }
}

/**
 * 정산서를 만든다. 파일은 저장하지 않고 받을 때 DB 행으로 다시 만든다
 * 본문이 receiptIds 면 정산서 없이 저장해 둔 영수증으로 만든다
 */
export async function createSettlement(
  db: ExpenseDb, userId: string, raw: unknown, isUuid: (v: unknown) => boolean,
): Promise<SettlementCreateResult> {
  const request = readSettlementRequest(raw, isUuid)
  if (request.kind === 'saved') return createSettlementFromSaved(db, userId, request.ids)
  const input = request.input
  const { receipts } = input

  if (!input.allowDuplicates) {
    // 통째 중복을 먼저 본다. 영수증 단위 검사가 먼저면 이 경우가 늘 그쪽에 걸려 기존 정산서를 못 알려 준다
    const same = await findSameSettlement(db, receipts)
    if (same) {
      throw new ExpenseConflict({
        code: 'DUPLICATE_SETTLEMENT', settlementId: same.id, fileId: same.file_id,
        excelFilename: same.excel_filename, zipFilename: same.zip_filename, error: EXPENSE_MSG.dupSettlement,
      })
    }
    await assertNoDuplicateReceipts(db, receipts)
  }

  const userName = await settlementUserName(db, userId)
  const renamed = await renamedFor(db, receipts, userName)

  const first = receipts[0]
  // 원본은 요청 card_type 하나로 라벨을 붙여 늘 '개인' 이 됐다 (명세 12-2), 영수증 중 하나라도 법인이면 법인
  const label = receipts.some((r) => r.cardType === CORP_CARD) ? '법인' : cardLabel(input.cardType)
  const settlement = await insertSettlementRow(db, {
    user_id: userId,
    user_name: userName,
    // 정산서 카드 구분은 파일명 라벨과 같은 규칙으로 정한다, 첫 영수증만 보면 라벨과 갈린다
    card_type: label === '법인' ? CORP_CARD : PERSONAL_CARD,
    card_number: first.cardNumber || input.cardNumber,
    national_project: first.nationalProject || input.nationalProject || DEFAULT_NATIONAL_PROJECT,
    expense_detail: first.expenseDetail || input.expenseDetail,
    attendees: first.attendees || input.attendees,
    total_receipts: receipts.length,
  }, userName, label)

  const rows = receiptInsertRows(userId, settlement.id, input, renamed)
  const { error } = await db.from(RECEIPTS).insert(rows)
  if (error) {
    // 영수증이 못 들어갔으면 빈 정산서를 남기지 않는다
    await db.from(SETTLEMENTS).delete().eq('id', settlement.id)
    throw new Error(error.message)
  }

  return {
    settlementId: settlement.id,
    fileId: settlement.file_id,
    excelFilename: settlement.excel_filename,
    zipFilename: settlement.zip_filename,
    totalAmount: receipts.reduce((sum, r) => sum + r.totalAmount, 0),
    receiptCount: receipts.length,
  }
}

/** 정산서 없이 영수증만 저장한다. 목록에 「정산서 미생성」으로 남고 나중에 골라 정산서를 만든다 */
export async function saveReceipts(db: ExpenseDb, userId: string, raw: unknown): Promise<ReceiptSaveResult> {
  const input = readSettlementInput(raw)
  if (!input.allowDuplicates) await assertNoDuplicateReceipts(db, input.receipts)
  const userName = await settlementUserName(db, userId)
  const renamed = await renamedFor(db, input.receipts, userName)
  const { data, error } = await db.from(RECEIPTS).insert(receiptInsertRows(userId, null, input, renamed)).select('id')
  if (error) throw new Error(error.message)
  const ids = ((data ?? []) as { id: string }[]).map((r) => r.id)
  return {
    receiptIds: ids,
    receiptCount: ids.length,
    totalAmount: input.receipts.reduce((sum, r) => sum + r.totalAmount, 0),
  }
}

/** 고른 id 의 본인 영수증 행 (RLS 라 남의 id 는 안 읽힌다) */
async function receiptDbRows(db: ExpenseDb, ids: string[]): Promise<ReceiptDbRow[]> {
  const rows: ReceiptDbRow[] = []
  for (const part of chunks(ids)) {
    const { data, error } = await db.from(RECEIPTS).select(RECEIPT_COLS).in('id', part)
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as unknown as ReceiptDbRow[]))
  }
  return rows
}

/**
 * 붙이다 모자라면 붙인 것을 떼고 빈 정산서를 지운다.
 * 떼기가 실패하면 정산서를 지우지 않는다, 지우면 cascade 로 영수증까지 사라진다
 */
async function undoAttach(db: ExpenseDb, settlementId: string): Promise<boolean> {
  const { error } = await db.from(RECEIPTS).update({ settlement_id: null }).eq('settlement_id', settlementId)
  if (error) {
    console.error('[expense] 붙이기 되돌리기 실패, 정산서를 남김:', settlementId, error.message)
    // 남은 정산서의 장수를 실제 붙은 수로 맞춘다, 고른 수로 남으면 목록이 거짓을 말한다
    const { count } = await db.from(RECEIPTS).select('id', { count: 'exact', head: true }).eq('settlement_id', settlementId)
    await db.from(SETTLEMENTS).update({ total_receipts: count ?? 0 }).eq('id', settlementId)
    return false
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error: delError } = await db.from(SETTLEMENTS).delete().eq('id', settlementId)
    if (!delError) return true
    console.error('[expense] 빈 정산서 지우기 실패:', settlementId, delError.message)
  }
  return false
}

/** 정산서 없는 영수증만 붙인다 (settlement_id is null 조건). 붙은 수를 돌려준다 */
async function attachUnsettled(db: ExpenseDb, settlementId: string, ids: string[]): Promise<number> {
  let attached = 0
  for (const part of chunks(ids)) {
    const { data, error } = await db.from(RECEIPTS).update({ settlement_id: settlementId })
      .in('id', part).is('settlement_id', null).select('id')
    if (error) throw new Error(error.message)
    attached += (data ?? []).length
  }
  return attached
}

/** 이름 하나를 바꾼다. 이번 정산서에 붙은 줄만 */
async function setRenamed(db: ExpenseDb, settlementId: string, id: string, name: string): Promise<boolean> {
  const { error } = await db.from(RECEIPTS).update({ renamed_filename: name }).eq('id', id).eq('settlement_id', settlementId)
  if (error) console.error('[expense] 이름 다시 매기기 실패:', id, error.message)
  return !error
}

/**
 * 붙인 뒤 이름 번호를 다시 매긴다. 실패한 것만 한 번 더 하고, 그래도 실패하면 바꾼 이름을 돌려놓고
 * 정산서 만들기를 되돌린 뒤 오류로 돌려준다 (번호가 반쯤 매겨진 정산서를 성공으로 남기지 않는다)
 */
async function renameAttached(db: ExpenseDb, settlementId: string, sorted: readonly ReceiptDbRow[], renamed: readonly string[]): Promise<void> {
  const jobs = sorted.map((r, i) => ({ id: r.id, name: renamed[i], before: r.renamed_filename }))
  const failed = await retryFailedOnce(jobs, async (batch) => {
    const ok = await mapPool(batch, IMAGE_READ_CONCURRENCY, (j) => setRenamed(db, settlementId, j.id, j.name))
    return batch.filter((_, i) => !ok[i])
  })
  if (failed.length === 0) return
  // 복원은 떼기 전에 한다, setRenamed 가 이번 정산서에 붙은 줄만 고치기 때문
  const changed = jobs.filter((j) => !failed.includes(j))
  const restored = await mapPool(changed, IMAGE_READ_CONCURRENCY, (j) => setRenamed(db, settlementId, j.id, j.before))
  const restoreFailed = changed.filter((_, i) => !restored[i]).map((j) => j.id)
  const undone = await undoAttach(db, settlementId)
  if (!undone || restoreFailed.length > 0) {
    console.error('[expense] 이름 다시 매기기 되돌리기가 덜 됨:', { settlementId, undone, restoreFailed })
  }
  throw rollbackError({ undone, restoreFailed: restoreFailed.length })
}

/** 저장해 둔 영수증(정산서 미생성)을 골라 정산서를 만든다. 이름 번호는 이 정산서 안에서 다시 매긴다 */
async function createSettlementFromSaved(db: ExpenseDb, userId: string, ids: string[]): Promise<SettlementCreateResult> {
  const rows = await receiptDbRows(db, ids)
  if (rows.length !== ids.length) throw new ExpenseError(404, EXPENSE_MSG.notFoundReceipt)
  checkSavedForSettlement(rows)

  const sorted = [...rows].sort((a, b) => cmp(a.use_date, b.use_date) || cmp(a.created_at, b.created_at) || cmp(a.id, b.id))
  const userName = await settlementUserName(db, userId)
  const renamed = await renamedFor(
    db, sorted.map((r) => ({ useDate: r.use_date, originalFilename: r.original_filename, imageHash: r.image_hash })), userName,
  )
  const label = sorted.some((r) => isCorpCard(r.card_type)) ? '법인' : '개인'
  const first = sorted[0]
  const settlement = await insertSettlementRow(db, {
    user_id: userId,
    user_name: userName,
    card_type: label === '법인' ? CORP_CARD : PERSONAL_CARD,
    card_number: first.card_number,
    national_project: first.national_project || DEFAULT_NATIONAL_PROJECT,
    expense_detail: first.expense_detail,
    attendees: first.attendees,
    total_receipts: sorted.length,
  }, userName, label)

  let attached: number
  try {
    attached = await attachUnsettled(db, settlement.id, ids)
  } catch (e) {
    await undoAttach(db, settlement.id)
    throw e
  }
  if (attached !== ids.length) {
    // 그사이 다른 요청이 먼저 붙였거나 지웠다. 되돌리기까지 실패하면 409 로 덮지 않고 실패를 드러낸다
    if (!(await undoAttach(db, settlement.id))) throw rollbackError({ undone: false, restoreFailed: 0 })
    // 되돌린 뒤 다시 읽어 지워진 것과 이미 정산된 것을 가른다, 지워진 것을 「이미 정산서에 든」 으로 말하지 않는다
    throw attachShortfallError(ids, await receiptDbRows(db, ids))
  }

  await renameAttached(db, settlement.id, sorted, renamed)

  return {
    settlementId: settlement.id,
    fileId: settlement.file_id,
    excelFilename: settlement.excel_filename,
    zipFilename: settlement.zip_filename,
    totalAmount: sorted.reduce((sum, r) => sum + num(r.total_amount), 0),
    receiptCount: sorted.length,
  }
}

// ── 정산서 목록 · 파일 ──────────────────────────────────

/** 최근 정산서, 만든 날 최신순 */
export async function listSettlements(db: ExpenseDb, limitRaw: string | null): Promise<SettlementSummary[]> {
  const n = Number(limitRaw)
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIST_LIMIT) : DEFAULT_LIST_LIMIT
  const { data, error } = await db.from(SETTLEMENTS).select(SETTLEMENT_COLS).order('created_at', { ascending: false }).limit(limit)
  if (error) throw new Error(error.message)
  const settlements = (data ?? []) as unknown as SettlementDbRow[]
  const totals = new Map<string, number>()
  const ids = settlements.map((s) => s.id)
  for (const part of chunks(ids)) {
    const rows = await readAll<{ settlement_id: string; total_amount: number | string }>((from, to) =>
      db.from(RECEIPTS).select('settlement_id, total_amount').in('settlement_id', part).range(from, to),
    )
    for (const r of rows) totals.set(r.settlement_id, (totals.get(r.settlement_id) ?? 0) + num(r.total_amount))
  }
  return settlements.map((s) => toSettlementSummary(s, totals.get(s.id) ?? 0))
}

export interface ExpenseFile {
  filename: string
  contentType: string
  bytes: Buffer
  /** 묶음에서 원본 이미지를 못 찾은 영수증 수 (묶음일 때만) */
  missingImages?: number
}

/** 묶음 창구가 못 찾은 이미지 수를 알려 주는 응답 머리글 */
export const MISSING_IMAGES_HEADER = 'X-Expense-Missing-Images'

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const ZIP_TYPE = 'application/zip'

function excelRecord(r: ReceiptDbRow, userName: string, entryName?: string | null): ExcelRecord {
  const s = settlementOf(r)
  return {
    useDate: r.use_date,
    userName,
    vendorName: r.vendor_name,
    businessNumber: r.business_number,
    totalAmount: num(r.total_amount),
    vat: num(r.vat),
    category: classifyCategory(r.vendor_name, r.transport_from, r.transport_to),
    nationalProject: r.national_project || s?.national_project || DEFAULT_NATIONAL_PROJECT,
    expenseDetail: r.expense_detail || s?.expense_detail || '',
    attendees: r.attendees || s?.attendees || '',
    renamedFilename: entryName || r.renamed_filename || r.original_filename,
  }
}

/** 묶음과 엑셀이 함께 쓰는 영수증 이름. 묶음 안에서 겹치면 _2 를 붙인 이름을 엑셀에도 적는다 */
function entryNamesFor(rows: ReceiptDbRow[], excelName: string): (string | null)[] {
  const paths = zipEntryPaths(
    rows.map((r) => ({ useDate: r.use_date, renamedFilename: r.renamed_filename || r.original_filename })),
    [excelEntryName(excelName)],
  )
  return paths.map((p) => (p ? entryBaseName(p) : null))
}

/** 동시에 n 개씩 돌린다, 결과는 원래 순서 */
async function mapPool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await work(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/** 묶음에 넣을 이미지를 다섯 장씩 읽는다. 못 찾은 수를 함께 센다 */
async function zipImages(db: ExpenseDb, rows: ReceiptDbRow[], names: (string | null)[]) {
  const cache = await cacheInfo(db, rows.map((r) => r.image_hash ?? ''))
  const images = await mapPool(rows.map((r, i) => ({ r, name: names[i] ?? '' })), IMAGE_READ_CONCURRENCY, async ({ r, name }) => ({
    useDate: r.use_date,
    renamedFilename: name,
    bytes: r.image_hash ? await imageBytes(cache.get(r.image_hash)) : null,
  }))
  const missing = images.filter((img) => img.renamedFilename && !(img.bytes && img.bytes.length > 0)).length
  return { images, missing }
}

/** 저장된 정산서의 엑셀이나 묶음을 DB 행으로 다시 만든다 (명세 6.3) */
export async function buildSettlementFiles(db: ExpenseDb, settlementId: string, kind: 'excel' | 'zip'): Promise<ExpenseFile> {
  const { data, error } = await db.from(SETTLEMENTS).select(SETTLEMENT_COLS).eq('id', settlementId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new ExpenseError(404, EXPENSE_MSG.notFoundSettlement)
  const settlement = data as unknown as SettlementDbRow
  const rows = await readAll<ReceiptDbRow>((from, to) =>
    db.from(RECEIPTS).select(RECEIPT_WITH_SETTLEMENT).eq('settlement_id', settlementId)
      .order('created_at', { ascending: true }).order('renamed_filename', { ascending: true }).range(from, to),
  )
  const names = entryNamesFor(rows, settlement.excel_filename)
  const excel = await buildSettlementWorkbook(rows.map((r, i) => excelRecord(r, settlement.user_name, names[i])))
  if (kind === 'excel') return { filename: settlement.excel_filename, contentType: XLSX_TYPE, bytes: excel }
  const { images, missing } = await zipImages(db, rows, names)
  const zip = await buildSettlementZip({
    excelName: settlement.excel_filename, excelBuffer: excel, images, placeholderWhenMissing: true,
  })
  return { filename: settlement.zip_filename, contentType: ZIP_TYPE, bytes: zip, missingImages: missing }
}

/** 고른 영수증으로 즉석 정산서, 저장하지 않는다 (명세 6.4) */
export async function buildAdHocFiles(
  db: ExpenseDb, userId: string, raw: unknown, isUuid: (v: unknown) => boolean,
): Promise<ExpenseFile> {
  const { ids, format } = readExportInput(raw, isUuid)
  const rows: ReceiptDbRow[] = []
  for (const part of chunks(ids)) {
    const { data, error } = await db.from(RECEIPTS).select(RECEIPT_WITH_SETTLEMENT).in('id', part)
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as unknown as ReceiptDbRow[]))
  }
  if (rows.length === 0) throw new ExpenseError(400, EXPENSE_MSG.noSelection)
  // 같은 사용일시면 바뀐 이름, 그다음 id 로 가른다. 받을 때마다 순서와 _2 붙는 자리가 같아야 한다
  const sorted = [...rows].sort((a, b) =>
    cmp(a.use_date, b.use_date) || cmp(a.renamed_filename ?? '', b.renamed_filename ?? '') || cmp(a.id, b.id))

  // 첫 줄이 정산서 없는 영수증이어도 사용자 이름을 쓴다 (예전에는 첫 줄의 정산서 이름만 봐 「사용자」가 됐다)
  let user: string
  try {
    user = sanitizeUserName(ownerNameOf(sorted) || (await ownNameFor(db, sorted, userId)) || FALLBACK_USER)
  } catch {
    user = FALLBACK_USER
  }
  const label = sorted.some((r) => isCorpCard(r.card_type || settlementOf(r)?.card_type)) ? '법인' : '개인'
  const names = settlementFileNames(user, label, newFileId())
  const entryNames = entryNamesFor(sorted, names.excel)
  const excel = await buildSettlementWorkbook(sorted.map((r, i) => excelRecord(r, settlementOf(r)?.user_name || user, entryNames[i])))
  if (format === 'excel') return { filename: names.excel, contentType: XLSX_TYPE, bytes: excel }
  const { images, missing } = await zipImages(db, sorted, entryNames)
  const zip = await buildSettlementZip({
    excelName: names.excel, excelBuffer: excel, images: images.filter((img) => img.renamedFilename), placeholderWhenMissing: false,
  })
  return { filename: names.zip, contentType: ZIP_TYPE, bytes: zip, missingImages: missing }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 파일 응답, 한글 이름은 filename* 로 (명세 2 ad-hoc). 묶음이면 못 찾은 이미지 수를 머리글로 싣는다 */
export function fileResponse(f: ExpenseFile): NextResponse {
  return new NextResponse(new Uint8Array(f.bytes), {
    status: 200,
    headers: {
      'Content-Type': f.contentType,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
      'Cache-Control': 'private, no-store',
      ...(f.missingImages !== undefined ? { [MISSING_IMAGES_HEADER]: String(f.missingImages) } : {}),
    },
  })
}

// ── 통계 ────────────────────────────────────────────────

/** 이번 달 'YYYY.MM' (KST) */
export function kstMonthPrefix(now: Date = new Date()): string {
  const kst = new Date(now.getTime() + KST_OFFSET_MS)
  return `${kst.getUTCFullYear()}.${String(kst.getUTCMonth() + 1).padStart(2, '0')}`
}

/** 영수증 단위 통계. 법인 개인은 영수증 card_type, 이번 달은 사용일시로 센다 (명세 12-3 을 고침) */
export async function expenseStats(db: ExpenseDb, now: Date = new Date()): Promise<ExpenseStats> {
  const rows = await readAll<{ card_type: string; total_amount: number | string; use_date: string; settlement_id: string | null }>((from, to) =>
    db.from(RECEIPTS).select('card_type, total_amount, use_date, settlement_id').order('id', { ascending: true }).range(from, to),
  )
  const month = kstMonthPrefix(now)
  const stats: ExpenseStats = {
    totalCount: 0, totalAmount: 0, corpCount: 0, corpAmount: 0, persCount: 0, persAmount: 0, monthCount: 0, monthAmount: 0,
    unsettledCount: 0, unsettledAmount: 0,
  }
  for (const r of rows) {
    const amount = num(r.total_amount)
    stats.totalCount += 1
    stats.totalAmount += amount
    if (isCorpCard(r.card_type)) {
      stats.corpCount += 1
      stats.corpAmount += amount
    } else {
      stats.persCount += 1
      stats.persAmount += amount
    }
    if ((r.use_date ?? '').startsWith(month)) {
      stats.monthCount += 1
      stats.monthAmount += amount
    }
    if (r.settlement_id === null) {
      stats.unsettledCount += 1
      stats.unsettledAmount += amount
    }
  }
  return stats
}
