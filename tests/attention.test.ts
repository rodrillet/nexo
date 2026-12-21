import assert from 'node:assert/strict'
import test from 'node:test'
import {
  markAttention,
  visibleAttention,
  type AttentionItem,
  type AttentionState,
} from '../server/attention.js'

const item = (kind: AttentionItem['kind'], signal: string, taskId = 't1'): AttentionItem => ({
  id: kind + ':' + taskId,
  kind,
  taskId,
  projectId: 'p1',
  project: 'Orbit',
  key: 'ORB',
  number: 1,
  title: 'Tarefa',
  version: 1,
  assignee: 'Atlas',
  locked: false,
  detail: '',
  since: '2026-12-21T10:00:00.000Z',
  signal,
})
const empty: AttentionState = { snoozed: {}, dismissed: {}, read: {} }
const now = Date.parse('2026-12-21T12:00:00.000Z')
const until = '2026-12-21T15:00:00.000Z'
const ids = (rows: AttentionItem[]) => rows.map((r) => r.id)

test('adiar esconde o item e ele volta na hora marcada', () => {
  const items = [item('stalled', 'stalled'), item('overdue', '2026-12-01', 't2')]
  const state = markAttention(empty, items, { id: 'stalled:t1', action: 'snooze', until }, now)
  assert.deepEqual(ids(visibleAttention(items, state, now)), ['overdue:t2'])
  assert.deepEqual(ids(visibleAttention(items, state, Date.parse(until) + 1)), ['stalled:t1', 'overdue:t2'])
})
test('item adiado volta antes quando o sinal muda ou o agente pede intervenção', () => {
  const checks = item('checks', 'https://github.com/a/b/pull/1:fail')
  const state = markAttention(empty, [checks], { id: checks.id, action: 'snooze', until }, now)
  assert.deepEqual(visibleAttention([checks], state, now), [])
  const changed = { ...checks, signal: 'https://github.com/a/b/pull/2:fail' }
  assert.deepEqual(ids(visibleAttention([changed], state, now)), [checks.id])
  // A tarefa parada foi adiada; o pedido novo do agente é outro item e aparece na hora.
  const stalled = item('stalled', 'stalled')
  const quiet = markAttention(empty, [stalled], { id: stalled.id, action: 'snooze', until }, now)
  assert.deepEqual(ids(visibleAttention([item('request', 'r1')], quiet, now)), ['request:t1'])
})
test('dispensar só marca como visto e não vale para o que bloqueia um agente', () => {
  const review = item('review', 'review:#1openpass')
  const state = markAttention(empty, [review], { id: review.id, action: 'dismiss' }, now)
  assert.deepEqual(visibleAttention([review], state, now), [])
  assert.deepEqual(ids(visibleAttention([{ ...review, signal: 'review:#1openfail' }], state, now)), [
    review.id,
  ])
  assert.throws(() =>
    markAttention(empty, [item('request', 'r1')], { id: 'request:t1', action: 'dismiss' }, now),
  )
})
test('lida e não lida acompanham o sinal; estado de itens que saíram é descartado', () => {
  const a = item('overdue', '2026-12-01')
  const read = markAttention(empty, [a], { id: a.id, action: 'read' }, now)
  assert.equal(visibleAttention([a], read, now)[0].read, true)
  assert.equal(visibleAttention([{ ...a, signal: '2026-12-05' }], read, now)[0].read, false)
  assert.equal(
    visibleAttention([a], markAttention(read, [a], { id: a.id, action: 'unread' }, now), now)[0].read,
    false,
  )
  const b = item('stalled', 'stalled', 't2')
  const next = markAttention(read, [b], { id: b.id, action: 'read' }, now)
  assert.deepEqual(Object.keys(next.read), [b.id])
})
test('recusa horário no passado e item que não existe mais', () => {
  const a = item('stalled', 'stalled')
  assert.throws(() =>
    markAttention(empty, [a], { id: a.id, action: 'snooze', until: '2026-12-21T11:00:00.000Z' }, now),
  )
  assert.throws(() => markAttention(empty, [a], { id: 'stalled:zz', action: 'read' }, now))
})
