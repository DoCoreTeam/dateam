// DARA 기존 기록을 teamda 영수증 정산 표로 옮긴다 (P0191 I08)
//
// 사용: cd apps/web && node --env-file=.env.local ../../scripts/expense/migrate-dara.mjs --db <dara.db> [--user 김도현] [--dry-run]
//
// DARA 는 SQLite 한 파일(dara.db)에 사용자 구분 없이 기록을 두었다. 지금 기록은 모두 김도현 것이라
// --user 로 받은 이름의 teamda 계정 하나에 전부 붙인다(이름이 정확히 한 명일 때만 진행).
// 영수증 원본 이미지(ocr_cache.image_bytes)는 회사 드라이브 AX사업본부/영수증정산/{이름} 에 올리고 표에는 파일 id 만 남긴다.
// 다시 돌려도 중복이 생기지 않는다: 캐시는 (user_id, image_hash), 정산은 (user_id, file_id), 영수증은 (user_id, legacy_id) 로 본다.
// 생성 파일(엑셀 ZIP)은 옮기지 않는다, 화면이 DB 와 이미지로 다시 만든다.
//
// 보안: 운영 쓰기는 expense_* 세 표와 드라이브뿐, 기존 표는 읽기(profiles) 만. 서비스롤 키는 .env.local 에서만 읽고 찍지 않는다
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB = path.resolve(HERE, '../../apps/web')
const args = process.argv.slice(2)
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d }
const DB = arg('--db')
const USER = arg('--user', '김도현')
const DRY = args.includes('--dry-run')
if (!DB) { console.error('--db <dara.db 경로> 가 필요합니다'); process.exit(1) }

const sql = (q) => JSON.parse(execFileSync('sqlite3', ['-json', DB, q], { encoding: 'utf8', maxBuffer: 1 << 28 }) || '[]')

function mimeOf(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.slice(0, 4).toString() === '%PDF') return 'application/pdf'
  return 'image/png'
}
const utc = (s) => (s ? s.replace(' ', 'T') + 'Z' : new Date().toISOString())
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

async function main() {
  const req = createRequire(path.join(WEB, 'package.json'))
  const jiti = req('/Users/dohyeonkim/node_modules/jiti').createJiti(WEB + '/', {
    alias: { '@': WEB, 'server-only': path.join(HERE, 'empty.cjs'), googleapis: path.join(WEB, 'node_modules/googleapis/build/src/index.js') },
  })
  const { createClient } = req('@supabase/supabase-js')
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const { contentKey } = await jiti.import(path.join(WEB, 'lib/expense/rules.ts'))

  const { data: people, error: pe } = await db.from('profiles').select('id, name').eq('name', USER).is('deleted_at', null)
  if (pe) throw pe
  if (!people || people.length !== 1) throw new Error(`이름 ${USER} 인 계정이 정확히 한 명이 아닙니다 (${people?.length ?? 0}명)`)
  const userId = people[0].id

  const sessions = sql('select * from sessions order by id')
  const receipts = sql('select * from receipts order by id')
  const caches = sql('select image_hash, original_filename, ocr_json, created_at from ocr_cache')
  console.log(`원본: 정산 ${sessions.length} 영수증 ${receipts.length} 캐시 ${caches.length}, 대상 계정 ${USER}`)
  if (DRY) return

  // 1 이미지와 캐시
  const dir = mkdtempSync(path.join(tmpdir(), 'dara-img-'))
  try {
    // image_hash 가 파일 경로가 되므로 sha256 16진 64자만 쓴다 ('../' 를 품은 값이 임시 폴더 밖에 쓰지 않게)
    execFileSync('sqlite3', [DB, `select writefile('${dir}/' || image_hash, image_bytes) from ocr_cache where image_bytes is not null and length(image_hash) = 64 and image_hash not glob '*[^0-9a-f]*'`])
    const have = new Set(readdirSync(dir))
    const { saveReceiptImage } = await jiti.import(path.join(WEB, 'lib/expense/storage.ts'))
    const { data: existing } = await db.from('expense_ocr_cache').select('image_hash, drive_file_id').eq('user_id', userId)
    const known = new Map((existing ?? []).map((r) => [r.image_hash, r.drive_file_id]))
    const ocrByHash = new Map()
    let uploaded = 0, skipped = 0, noDrive = 0
    for (const c of caches) {
      if (!/^[0-9a-f]{64}$/.test(String(c.image_hash || ''))) { console.warn('해시 형식이 아닌 캐시 건너뜀'); continue }
      const ocr = JSON.parse(c.ocr_json || '{}')
      ocrByHash.set(c.image_hash, ocr)
      if (known.get(c.image_hash)) { skipped++; continue }
      let driveId = null, mime = 'image/png'
      if (have.has(c.image_hash)) {
        const bytes = readFileSync(path.join(dir, c.image_hash))
        mime = mimeOf(bytes)
        const r = await saveReceiptImage({ userName: USER, fileName: c.original_filename || c.image_hash, mimeType: mime, bytes })
        if (!r.fileId) { noDrive++; throw new Error('드라이브 저장 실패: ' + r.reason) }
        driveId = r.fileId; uploaded++
      }
      const { error } = await db.from('expense_ocr_cache').upsert({
        user_id: userId, image_hash: c.image_hash, original_filename: c.original_filename || '', mime_type: mime,
        ocr_json: ocr, drive_file_id: driveId, created_at: utc(c.created_at),
      }, { onConflict: 'user_id,image_hash' })
      if (error) throw error
    }
    console.log(`캐시: 새로 올림 ${uploaded}, 이미 있음 ${skipped}, 드라이브 실패 ${noDrive}`)

    // 2 정산
    const sidMap = new Map()
    for (const s of sessions) {
      const fileId = (String(s.excel_filename || '').match(/_([a-f0-9]{8})\.(xlsx|zip)$/) || [])[1] || `legacy-${s.id}`
      const { data: ex } = await db.from('expense_settlements').select('id').eq('user_id', userId).eq('file_id', fileId).maybeSingle()
      if (ex) { sidMap.set(s.id, ex.id); continue }
      const { data, error } = await db.from('expense_settlements').insert({
        user_id: userId, user_name: s.user_name || USER, card_type: s.card_type || '개인카드', card_number: s.card_number || '',
        national_project: s.national_project || '해당사안없음', expense_detail: s.expense_detail || '', attendees: s.attendees || '',
        total_receipts: s.total_receipts || 0, file_id: fileId, excel_filename: s.excel_filename || '', zip_filename: s.zip_filename || '',
        legacy_id: s.id, created_at: utc(s.created_at),
      }).select('id').single()
      if (error) throw error
      sidMap.set(s.id, data.id)
    }

    // 3 영수증
    const { data: exR } = await db.from('expense_receipts').select('legacy_id').eq('user_id', userId).not('legacy_id', 'is', null)
    const doneR = new Set((exR ?? []).map((r) => r.legacy_id))
    const sessById = new Map(sessions.map((s) => [s.id, s]))
    const rows = []
    for (const r of receipts) {
      if (doneR.has(r.id)) continue
      const s = sessById.get(r.session_id) || {}
      const ocr = ocrByHash.get(r.image_hash) || {}
      // 337 뒤로 settlement_id 가 비어도 들어간다, 짝 없는 영수증이 정산서 미생성으로 조용히 섞이지 않게 멈춘다
      const sid = sidMap.get(r.session_id)
      if (!sid) throw new Error('정산서 짝이 없는 영수증: ' + r.id)
      rows.push({
        user_id: userId, settlement_id: sid, original_filename: r.original_filename || '',
        renamed_filename: r.renamed_filename || '', use_date: r.use_date || '', vendor_name: r.vendor_name || '',
        business_number: r.business_number || '', total_amount: num(r.total_amount), vat: num(r.vat),
        service_charge: num(r.service_charge), vat_calculated: !!r.vat_calculated, card_type: r.card_type || s.card_type || '개인카드',
        card_number: s.card_number || '', transport_from: ocr.transport_from || null, transport_to: ocr.transport_to || null,
        image_hash: r.image_hash || null, content_key: contentKey(r.use_date, r.total_amount, r.business_number) || null,
        expense_detail: r.expense_detail || s.expense_detail || '', attendees: r.attendees || s.attendees || '',
        national_project: r.national_project || s.national_project || '해당사안없음', legacy_id: r.id, created_at: utc(r.created_at),
      })
    }
    for (let i = 0; i < rows.length; i += 100) {
      const { error } = await db.from('expense_receipts').insert(rows.slice(i, i + 100))
      if (error) throw error
    }
    console.log(`영수증: 새로 넣음 ${rows.length}, 이미 있음 ${doneR.size}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error('이전 실패:', e?.message ?? e); process.exit(1) })
