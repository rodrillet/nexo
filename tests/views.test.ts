import assert from 'node:assert/strict'
import test from 'node:test'
import { newViewId, reorder, sameView, viewsFor, type SavedView } from '../web/views.js'

const view = (id: string, more: Partial<SavedView> = {}): SavedView => ({
  id,
  name: id,
  filter: { priority: ['high', 'urgent'], label: [], special: [], scope: '', agent: '' },
  layout: {
    view: 'board',
    group: 'stage',
    sort: 'Ordem manual',
    hidden: ['key', 'due'],
    done: 'all',
    empty: true,
  },
  ...more,
})

test('visão igual ignora a ordem dos filtros e acusa qualquer outra diferença', () => {
  const a = view('a')
  const shuffled = view('b', {
    filter: { ...a.filter, priority: ['urgent', 'high'] },
    layout: { ...a.layout, hidden: ['due', 'key'] },
  })
  assert.equal(sameView(a, shuffled), true)
  assert.equal(sameView(a, view('c', { filter: { ...a.filter, agent: 'Atlas' } })), false)
  assert.equal(sameView(a, view('d', { layout: { ...a.layout, group: 'assignee' } })), false)
  assert.equal(sameView(a, view('e', { layout: { ...a.layout, empty: false } })), false)
})
test('lista as visões do projeto e as de todos, na ordem guardada', () => {
  const saved = [view('global'), view('outro', { projectId: 'p2' }), view('meu', { projectId: 'p1' })]
  assert.deepEqual(
    viewsFor(saved, 'p1').map((v) => v.id),
    ['global', 'meu'],
  )
  assert.deepEqual(viewsFor(undefined, 'p1'), [])
})
test('reordenar move o item para o lugar do alvo, nos dois sentidos', () => {
  assert.deepEqual(reorder(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(reorder(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c'])
  assert.deepEqual(reorder(['a', 'b'], 'x', 'b'), ['a', 'b'])
  assert.deepEqual(reorder(['a', 'b'], 'a', 'x'), ['a', 'b'])
})
test('identificador de visão cabe no formato aceito pelo link nexo://view', () => {
  for (let i = 0; i < 50; i++) assert.match(newViewId(), /^[a-z0-9]{8}$/)
})
