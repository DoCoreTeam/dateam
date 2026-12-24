import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorText, isNetworkError, loadErrorView } from './fetch-error.ts'
import { EXPENSE_LIST } from '../../lib/terms/expense-list.ts'

test('연결 실패(fetch 의 TypeError)는 원문 대신 용어집 문구, 브라우저마다 다른 원문을 다 잡는다', () => {
  for (const raw of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'fetch failed']) {
    const e = new TypeError(raw)
    assert.equal(isNetworkError(e), true, raw)
    assert.equal(errorText(e, EXPENSE_LIST.saveFail), '연결이 끊겨 저장하지 못했습니다. 연결을 확인하고 다시 눌러 주세요.')
  }
  assert.ok(!errorText(new TypeError('Failed to fetch'), EXPENSE_LIST.downloadFail)?.includes('Failed'))
})

test('서버가 준 문장은 그대로, 코드 결함 TypeError 와 모르는 값은 대신 문장, 취소는 보이지 않는다', () => {
  assert.equal(errorText(new Error('이미 정산서에 묶인 영수증입니다'), EXPENSE_LIST.saveFail), '이미 정산서에 묶인 영수증입니다')
  assert.equal(errorText(new TypeError("Cannot read properties of undefined (reading 'id')"), EXPENSE_LIST.saveFail), EXPENSE_LIST.saveFail)
  assert.equal(errorText('x', EXPENSE_LIST.saveFail), EXPENSE_LIST.saveFail)
  assert.equal(errorText(new Error(''), EXPENSE_LIST.saveFail), EXPENSE_LIST.saveFail)
  const abort = Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })
  assert.equal(errorText(abort, EXPENSE_LIST.saveFail), null)
})

test('불러오기 실패 판: 연결 실패는 용어집 문구만, 서버 문장은 덧붙이고, 원문은 싣지 않는다', () => {
  assert.deepEqual(loadErrorView(new TypeError('Failed to fetch'), EXPENSE_LIST.loadError), { message: EXPENSE_LIST.networkFail(EXPENSE_LIST.loadError) })
  assert.deepEqual(loadErrorView(new Error('권한이 없습니다'), EXPENSE_LIST.loadError), { message: EXPENSE_LIST.loadError, code: '권한이 없습니다' })
  assert.deepEqual(loadErrorView(new TypeError('x is not a function'), EXPENSE_LIST.loadError), { message: EXPENSE_LIST.loadError })
  assert.deepEqual(loadErrorView(undefined, EXPENSE_LIST.loadError), { message: EXPENSE_LIST.loadError })
})
