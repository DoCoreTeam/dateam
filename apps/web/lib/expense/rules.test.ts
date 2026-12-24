import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bankersRound, contentKey, detectCardTypeFromNumber, revalidateCardType, fixYear, normalizeDateTime,
  classifyCategory, sanitizeUserName, generateRenamedFilenames, monthFolder, excelDateText,
  settlementFileNames, cardLabel, isCorpCard, toCardType, supplyAmount, estimateVat, newFileId, extForMime, DEFAULT_NATIONAL_PROJECT,
} from './rules.ts'

test('contentKey 는 명세 3.2 예시와 같다', () => {
  assert.equal(contentKey('2026.02.02.11:01:00', 17000), '2026.02.02.11:01:00|17000')
  assert.equal(contentKey('2026.01.14.00:00:00', 29900, '305-86-31590'), '2026.01.14.00:00:00|29900|3058631590')
  assert.equal(contentKey('2026.01.14.00:00:00', 29900, null), '2026.01.14.00:00:00|29900|')
  assert.equal(contentKey('  ', 100), '')
  assert.equal(contentKey(null, 100), '')
  assert.equal(contentKey('2026.02.02.11:01:00', 8500.5), '2026.02.02.11:01:00|8500')
  assert.equal(contentKey('2026.02.02.11:01:00', null), '2026.02.02.11:01:00|0')
})

test('bankersRound 는 Python round 처럼 짝수 쪽으로 간다', () => {
  assert.equal(bankersRound(2.5), 2)
  assert.equal(bankersRound(3.5), 4)
  assert.equal(bankersRound(-2.5), -2)
  assert.equal(bankersRound(2.4), 2)
  assert.equal(bankersRound(2.6), 3)
  assert.equal(bankersRound(Number.NaN), 0)
})

test('detectCardTypeFromNumber 는 BIN 으로 가른다', () => {
  assert.equal(detectCardTypeFromNumber('9461-****-****-1234'), '법인카드')
  assert.equal(detectCardTypeFromNumber('6221 12** **** 1234'), '법인카드')
  assert.equal(detectCardTypeFromNumber('6940-11'), '법인카드')
  assert.equal(detectCardTypeFromNumber('4518-****-****-1111'), '개인카드')
  assert.equal(detectCardTypeFromNumber('62**-****'), null)
  assert.equal(detectCardTypeFromNumber('622*-****'), '법인카드')
  assert.equal(detectCardTypeFromNumber('5***'), null)
  assert.equal(detectCardTypeFromNumber('****-1234'), null)
  assert.equal(detectCardTypeFromNumber(''), null)
  assert.equal(detectCardTypeFromNumber(null), null)
})

test('revalidateCardType 는 명세 4 단계 4 순서를 따른다', () => {
  assert.equal(revalidateCardType('개인카드', '9461-****'), '법인카드')
  assert.equal(revalidateCardType('법인카드', 'LGU+ 통신할인'), '개인카드')
  assert.equal(revalidateCardType('법인카드', '카카오페이'), '개인카드')
  assert.equal(revalidateCardType('법인카드', ''), '개인카드')
  assert.equal(revalidateCardType('법인카드', '4518-****'), '법인카드')
  assert.equal(revalidateCardType('알수없음', '4518-****'), '개인카드')
  assert.equal(revalidateCardType(null, null), '개인카드')
})

test('fixYear 는 두 자리 연도를 20XX 로 고친다', () => {
  assert.equal(fixYear('26.02.13.10:00:00'), '2026.02.13.10:00:00')
  assert.equal(fixYear('0026.02.13.10:00:00'), '2026.02.13.10:00:00')
  assert.equal(fixYear('2026.02.13.10:00:00'), '2026.02.13.10:00:00')
  assert.equal(fixYear('19.02.13'), '19.02.13')
  assert.equal(fixYear('abc'), 'abc')
  assert.equal(fixYear(''), '')
})

test('normalizeDateTime 은 여러 표기를 맞춘다', () => {
  assert.equal(normalizeDateTime('2026.02.10.10:30:42'), '2026.02.10.10:30:42')
  assert.equal(normalizeDateTime('2026.02.10.10:30'), '2026.02.10.10:30:00')
  assert.equal(normalizeDateTime('2026.02.10'), '2026.02.10.00:00:00')
  assert.equal(normalizeDateTime('2026-02-10 10:30:42'), '2026.02.10.10:30:42')
  assert.equal(normalizeDateTime('2026/2/3 9:05'), '2026.02.03.09:05:00')
  assert.equal(normalizeDateTime('2026-02-10T10:30:42Z'), '2026.02.10.10:30:42')
  assert.equal(normalizeDateTime(' 2026.2.3 '), '2026.02.03.00:00:00')
  assert.equal(normalizeDateTime('결제 10:30'), '결제 10:30:00')
  assert.equal(normalizeDateTime('모름'), '모름')
  assert.equal(normalizeDateTime(''), '')
})

test('classifyCategory 는 명세 5.1 표를 위에서부터 찾는다', () => {
  assert.equal(classifyCategory('카카오T일반택시'), '교통비')
  assert.equal(classifyCategory('Uber Taxi'), '교통비')
  assert.equal(classifyCategory('아무가게', '서울역', null), '교통비')
  assert.equal(classifyCategory('아무가게', null, '  부산역 '), '교통비')
  assert.equal(classifyCategory('스타벅스 강남점'), '식대')
  assert.equal(classifyCategory('신라호텔'), '숙박비')
  assert.equal(classifyCategory('ANTHROPIC'), '소프트웨어')
  assert.equal(classifyCategory('GS25 역삼점'), '소모품비')
  assert.equal(classifyCategory('XYZ'), '')
  assert.equal(classifyCategory(''), '')
})

test('sanitizeUserName 은 위험 문자를 지우고 비면 던진다', () => {
  assert.equal(sanitizeUserName(' ../김:도*현 '), '김도현')
  assert.throws(() => sanitizeUserName('../'), { message: '사용자명이 유효하지 않습니다' })
  assert.throws(() => sanitizeUserName('  '), { message: '사용자명이 유효하지 않습니다' })
})

test('generateRenamedFilenames 는 날짜 원본이름 순으로 날짜별 순번을 매기고 입력 순서로 돌려준다', () => {
  const rows = [
    { useDate: '2026.02.03.10:00:00', originalFilename: 'b.jpg' },
    { useDate: '2026.02.01.09:00:00', originalFilename: 'z.jpg' },
    { useDate: '2026.02.03.08:00:00', originalFilename: 'a.jpg', ext: 'pdf' },
    { useDate: '', originalFilename: 'x.jpg' },
  ]
  const out = generateRenamedFilenames(rows, '김도현', new Date(2026, 11, 21))
  assert.deepEqual(out, [
    '20260203_김도현_02.png',
    '20260201_김도현_01.png',
    '20260203_김도현_01.pdf',
    '20261221_김도현_01.png',
  ])
  assert.throws(() => generateRenamedFilenames(rows, '/'), { message: '사용자명이 유효하지 않습니다' })
})

test('monthFolder 와 excelDateText', () => {
  assert.equal(monthFolder('2026.07.01.10:00:00'), '2026-07/')
  assert.equal(monthFolder(''), '')
  assert.equal(monthFolder(null), '')
  assert.equal(monthFolder('20260701'), '')
  assert.equal(monthFolder('/x.y'), '')
  assert.equal(monthFolder('../a.b.c'), '')
  assert.equal(monthFolder('2026.7.01'), '')
  assert.equal(excelDateText('2026.07.01.10:00:05'), '2026-07-01 10:00:05')
  assert.equal(excelDateText('2026.07.01'), '2026.07.01')
})

test('settlementFileNames 와 cardLabel', () => {
  assert.deepEqual(settlementFileNames('김도현', '법인', 'abcd1234'), {
    excel: '정산서_김도현_법인_abcd1234.xlsx',
    zip: '정산서_김도현_법인_abcd1234.zip',
  })
  assert.equal(cardLabel('법인카드'), '법인')
  assert.equal(cardLabel('개인카드'), '개인')
})

test('금액 셈, 파일 아이디, 확장자', () => {
  assert.equal(supplyAmount(11000, 1000, 0), 10000)
  assert.equal(estimateVat(11000), 1000)
  assert.match(newFileId(), /^[0-9a-f]{8}$/)
  assert.equal(extForMime('image/jpeg'), 'jpg')
  assert.equal(extForMime('application/pdf'), 'pdf')
  assert.equal(extForMime('image/png'), 'png')
  assert.equal(DEFAULT_NATIONAL_PROJECT, '해당사안없음')
})

test('isCorpCard 와 toCardType: 같음 비교, 글자를 품었을 뿐인 값은 개인', () => {
  assert.equal(isCorpCard('법인카드'), true)
  assert.equal(isCorpCard('법인'), true, '옮겨 온 옛 값')
  assert.equal(isCorpCard('비법인카드'), false)
  assert.equal(isCorpCard('법인카드아님'), false)
  assert.equal(isCorpCard(null), false)
  assert.equal(toCardType('법인'), '법인카드')
  assert.equal(toCardType('비법인카드'), '개인카드')
  assert.equal(toCardType(''), '개인카드')
  assert.equal(cardLabel('비법인카드'), '개인', 'cardLabel 도 같은 판정을 쓴다')
})

test('법인 판정은 rules.ts 의 isCorpCard 한 곳, 다른 자리에 글자 포함 판정이 없다', async () => {
  const { readFileSync } = await import('node:fs')
  const files = [
    './rules.ts', './service.ts', './service-shape.ts',
    '../../components/expense/receipts/receipt-filter.ts',
    '../../components/expense/upload/ScanRowEditor.tsx',
    '../../components/expense/receipts/ReceiptEditForm.tsx',
  ]
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /includes\('법인'\)/, `${f}: 글자 포함 판정이 남았다`)
  }
  const rules = readFileSync(new URL('./rules.ts', import.meta.url), 'utf8')
  assert.equal((rules.match(/const CORP_CARD_VALUES/g) ?? []).length, 1)
  const shape = readFileSync(new URL('./service-shape.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(shape, /CORP_CARD_VALUES/, '판정 값 목록이 두 벌이다')
})
