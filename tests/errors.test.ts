import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { problem } from '../server/actions.js'
import { uniqueMessage } from '../server/store.js'

test('problem separa entrada inválida, conexão e falha interna', (t) => {
  t.mock.method(console, 'error', () => {})
  assert.equal(problem(new SyntaxError('Unexpected token'), 'board').status, 400)
  assert.equal(problem(z.string().safeParse(1).error, 'board').status, 400)
  assert.equal(problem(Object.assign(new Error('x'), { status: 409 }), 'update_task').status, 409)
  assert.equal(
    problem(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 'board').status,
    503,
  )
  assert.equal(problem(Object.assign(new Error('admin shutdown'), { code: '57P01' }), 'board').status, 503)
  assert.equal(problem(new Error('Connection terminated unexpectedly'), 'board').status, 503)
  const internal = problem(new TypeError("Cannot read properties of undefined (reading 'id')"), 'board')
  assert.equal(internal.status, 500)
  assert.doesNotMatch(internal.message, /undefined/)
})

test('uniqueMessage traduz cada restrição de unicidade', () => {
  assert.match(uniqueMessage('nexo_projects_key_key'), /sigla/)
  assert.match(uniqueMessage('nexo_tasks_projectId_githubIssue_key'), /issue/)
  assert.match(uniqueMessage('nexo_agents_projectId_name_key'), /agente/)
  assert.match(uniqueMessage('nexo_running_task'), /execução/)
  assert.match(uniqueMessage('nexo_lane_position'), /Releia/)
})
