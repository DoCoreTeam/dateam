import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  pickExpenseOcrModel, pickCommonGeminiModel, isValidModelName, isOcrCapableModel, EXPENSE_OCR_MODEL_META,
  OCR_LITE_FALLBACKS, resolveOcrModelChain, pickOcrServingModel, type OcrModelState,
} from './ocr-model.ts'
import { DEFAULT_GEMINI_MODEL, GEMINI_MODEL_FALLBACKS, resolveGeminiModelChain } from '../ai/gemini-model.ts'

test('영수증 판독 모델을 따로 골랐으면 그 모델을 쓴다', () => {
  const meta = { [EXPENSE_OCR_MODEL_META]: ' gemini-fast ', gemini_model: 'gemini-common' }
  assert.equal(pickExpenseOcrModel(meta), 'gemini-fast')
})

test('따로 고른 값이 없거나 비었으면 공통 모델을 따른다', () => {
  assert.equal(pickExpenseOcrModel({ gemini_model: 'gemini-common' }), 'gemini-common')
  assert.equal(pickExpenseOcrModel({ [EXPENSE_OCR_MODEL_META]: '   ', gemini_model: 'gemini-common' }), 'gemini-common')
  assert.equal(pickExpenseOcrModel({ [EXPENSE_OCR_MODEL_META]: 3, gemini_model: 'gemini-common' }), 'gemini-common')
})

test('둘 다 없으면 코드 기본값을 쓴다', () => {
  assert.equal(pickExpenseOcrModel({}), DEFAULT_GEMINI_MODEL)
  assert.equal(pickExpenseOcrModel(null), DEFAULT_GEMINI_MODEL)
  assert.equal(pickExpenseOcrModel({ gemini_model: '' }), DEFAULT_GEMINI_MODEL)
  assert.equal(pickCommonGeminiModel(undefined), DEFAULT_GEMINI_MODEL)
})

test('모델 이름은 영숫자와 . - _ / : 만, 1~100자', () => {
  assert.equal(isValidModelName('gemini-3.6-flash'), true)
  assert.equal(isValidModelName('models/gemini_2:latest'), true)
  assert.equal(isValidModelName('a'.repeat(100)), true)
  assert.equal(isValidModelName('a'.repeat(101)), false)
  assert.equal(isValidModelName(''), false)
  assert.equal(isValidModelName('gemini flash'), false)
  assert.equal(isValidModelName('<script>'), false)
  assert.equal(isValidModelName('모델'), false)
  assert.equal(isValidModelName('gemini\nflash'), false)
})

test('판독 모델 목록은 JSON 을 받는 gemini 계열만 남긴다', () => {
  for (const ok of ['gemini-3.6-flash', 'gemini-2.5-pro', 'gemini-flash-lite-latest', 'models/gemini-2.5-flash', DEFAULT_GEMINI_MODEL]) {
    assert.equal(isOcrCapableModel(ok), true, ok)
  }
  for (const no of [
    'lyria-realtime-exp', 'gemma-3-27b-it', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image',
    'gemini-2.0-flash-preview-image-generation', 'imagen-4.0-generate-001', 'gemini-embedding-001', 'text-embedding-004',
    'gemini-2.0-flash-live-001', 'gemini-live-2.5-flash-preview', 'gemini-2.5-flash-native-audio-preview',
    'gemini-2.5-computer-use-preview', 'gemini-robotics-er-1.5-preview', 'gemini-transcribe-preview',
    'antigravity-gemini', 'gemini-antigravity-preview', 'veo-3.0-generate-001', 'aqa', '', '  ',
  ]) {
    assert.equal(isOcrCapableModel(no), false, no)
  }
})


test('판독 사슬은 설정 모델 뒤에 lite 셋을 먼저, 그 뒤 공통 예비를 둔다', () => {
  const chain = resolveOcrModelChain('gemini-2.5-flash')
  assert.deepEqual(chain.slice(0, 4), ['gemini-2.5-flash', ...OCR_LITE_FALLBACKS])
  assert.deepEqual(OCR_LITE_FALLBACKS, ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'])
  for (const m of GEMINI_MODEL_FALLBACKS) assert.ok(chain.includes(m), m)
  assert.ok(chain.indexOf('gemini-flash-lite-latest') < chain.indexOf(DEFAULT_GEMINI_MODEL), 'lite 가 공통 예비보다 앞')
  assert.equal(new Set(chain).size, chain.length, '중복 없음')
})

test('설정 모델이 이미 lite 면 한 번만 들어간다', () => {
  const chain = resolveOcrModelChain('gemini-3.5-flash-lite')
  assert.equal(chain[0], 'gemini-3.5-flash-lite')
  assert.equal(chain.filter((m) => m === 'gemini-3.5-flash-lite').length, 1)
  assert.equal(chain[1], 'gemini-3.1-flash-lite')
})

test('다른 기능의 공통 사슬은 그대로다', () => {
  assert.deepEqual(resolveGeminiModelChain('gemini-x'), ['gemini-x', ...GEMINI_MODEL_FALLBACKS])
})

test('못 부를 때 실제 판독 모델: 확인해서 되는 첫 예비, 모르면 사슬 첫 lite', () => {
  const checks = new Map<string, OcrModelState>([
    ['gemini-2.5-flash', 'gone'], ['gemini-3.1-flash-lite', 'busy'], ['gemini-3.5-flash-lite', 'ok'],
  ])
  assert.equal(pickOcrServingModel('gemini-2.5-flash', checks), 'gemini-3.5-flash-lite')
  assert.equal(pickOcrServingModel('gemini-2.5-flash', new Map()), 'gemini-3.1-flash-lite')
  assert.equal(pickOcrServingModel('gemini-3.1-flash-lite', new Map([['gemini-3.1-flash-lite', 'gone']])), 'gemini-3.5-flash-lite')
})
