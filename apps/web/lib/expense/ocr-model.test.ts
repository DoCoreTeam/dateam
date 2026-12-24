import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickExpenseOcrModel, pickCommonGeminiModel, isValidModelName, EXPENSE_OCR_MODEL_META } from './ocr-model.ts'
import { DEFAULT_GEMINI_MODEL } from '../ai/gemini-model.ts'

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
