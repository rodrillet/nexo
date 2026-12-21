import assert from 'node:assert/strict'
import test from 'node:test'
import { inverse } from '../web/undo.js'
import type { Task } from '../server/types.js'

const task = (id: string, position: number, more: Partial<Task> = {}) =>
  ({
    id,
    position,
    status: 'doing',
    columnId: 'doing',
    assignee: 'Atlas',
    priority: 'medium',
    steps: [],
    ...more,
  }) as Task
const lane = [task('a', 1), task('b', 2), task('c', 3)]

test('Desfazer devolve etapa, posição, responsável e prioridade', () => {
  assert.deepEqual(
    inverse({ taskId: 'b', version: 4, status: 'review', columnId: 'review', beforeId: null }, lane[1], lane),
    {
      status: 'doing',
      columnId: 'doing',
      beforeId: 'c',
    },
  )
  // Último da coluna volta para o fim.
  assert.deepEqual(inverse({ status: 'done', columnId: 'done' }, lane[2], lane), {
    status: 'doing',
    columnId: 'doing',
    beforeId: null,
  })
  assert.deepEqual(inverse({ assignee: 'Luna', actor: 'Você' }, lane[0], lane), { assignee: 'Atlas' })
  assert.deepEqual(inverse({ priority: 'urgent' }, lane[0], lane), { priority: 'medium' })
})

test('Concluir pela interface devolve o checklist ao desfazer', () => {
  const steps = [
    { title: 'Um', done: true },
    { title: 'Dois', done: false },
  ]
  const open = task('d', 4, { steps })
  const back = inverse({ status: 'done', columnId: 'done', completeSteps: true }, open, [...lane, open]) as {
    steps: unknown
  }
  assert.deepEqual(back.steps, steps)
})

test('Edição de conteúdo e mudança sem efeito não geram desfazer', () => {
  assert.equal(inverse({ title: 'Outro', priority: 'high' }, lane[0], lane), undefined)
  assert.equal(inverse({ priority: 'medium' }, lane[0], lane), undefined)
  assert.equal(inverse({ intervention: null }, lane[0], lane), undefined)
})
