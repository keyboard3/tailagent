import test from 'node:test'
import assert from 'node:assert/strict'
import {turnQuestions} from '../src/turn-questions.mjs'

test('reads final Desktop question directives in order, preserving same-title questions', () => {
  const one = ':::question_for_user{}\n\nP5 颜色？\n\n1. 红\n2. 蓝\n\n:::'
  const free = ':::question_for_user{}\n\nP5 颜色？\n\n:::'
  assert.deepEqual(turnQuestions(one+'\n\n'+free), [
    {title:'P5 颜色？',options:['红','蓝']}, {title:'P5 颜色？',options:[]}
  ])
  for(const body of [one.slice(0,-1),'示例\n'+one,one+'\n例',one.replace('2.', '3.'),'~~~\n'+one+'\n~~~']) {
    assert.equal(turnQuestions(body),undefined)
  }
})
