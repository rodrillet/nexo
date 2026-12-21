import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeNotice, parseLink, projectLink, taskLink, viewLink } from '../web/links.js'

test('deep link aceita só tarefa e projeto no formato esperado', () => {
  assert.deepEqual(parseLink('task/NEX-80'), { key: 'NEX', number: 80 })
  assert.deepEqual(parseLink('task/nex-007'), { key: 'NEX', number: 7 })
  assert.deepEqual(parseLink('project/orb'), { key: 'ORB' })
  assert.deepEqual(parseLink(taskLink('AB12', 3)), { key: 'AB12', number: 3 })
  assert.deepEqual(parseLink(projectLink('NEX')), { key: 'NEX' })
  assert.deepEqual(parseLink(viewLink('ab12cd34')), { view: 'ab12cd34' })
  for (const bad of [
    '',
    'task/NEX',
    'task/NEX-0',
    'task/NEX-1/extra',
    'task/NEX-1?x=1',
    'task/N-1',
    'task/NEX-1234567890',
    'project/NEX-1',
    'project/../x',
    'project/<script>',
    'settings/NEX',
    'view/AB12CD34',
    'view/abc',
    'view/ab12cd34/x',
    ' task/NEX-1',
    'task/NEX-1\n',
    'project/' + 'A'.repeat(9),
    null,
    { key: 'NEX' },
  ])
    assert.equal(parseLink(bad), undefined, String(bad))
  assert.deepEqual(JSON.parse(nativeNotice('x'.repeat(200), 'task/NEX-1')), {
    text: 'x'.repeat(160),
    link: 'task/NEX-1',
  })
})
