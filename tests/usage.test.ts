import assert from 'node:assert/strict'
import test from 'node:test'
import { bySession } from '../server/cli-hook.js'
import type { Session } from '../server/types.js'
import { byModel, claudeTurns, cost, summarize } from '../server/usage.js'

const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
const line = (id: string, at: string, model: string, usage: object, type = 'assistant') =>
  JSON.stringify({ type, timestamp: at, message: { id, model, usage } })

test('custo estimado segue a tabela pública por modelo', () => {
  const million = 1_000_000
  // Fable 5.2: 8 de entrada, 40 de saída, leitura de cache a 0,025x, escrita a 1,25x e 2x.
  assert.equal(cost({ ...zero, model: 'claude-fable-5-2', inputTokens: million }), 8)
  assert.equal(cost({ ...zero, model: 'claude-mythos-5-2', outputTokens: million }), 40)
  assert.equal(cost({ ...zero, model: 'claude-fable-5-2', cacheReadTokens: million }), 0.2)
  assert.equal(cost({ ...zero, model: 'claude-fable-5-2', cacheWriteTokens: million }), 10)
  assert.equal(
    cost({ ...zero, model: 'claude-fable-5-2', cacheWriteTokens: million, cacheWrite1hTokens: million }),
    16,
  )
  assert.equal(cost({ ...zero, model: 'claude-opus-5-5', cacheReadTokens: million }), 0.2)
  assert.equal(cost({ ...zero, model: 'claude-sonnet-5-5', inputTokens: million, outputTokens: million }), 12)
  assert.equal(cost({ ...zero, model: 'claude-opus-4-7', cacheReadTokens: million }), 0.5)
  assert.equal(cost({ ...zero, model: 'claude-opus-4-20250514', inputTokens: million }), 15)
  assert.equal(cost({ ...zero, model: 'claude-haiku-4-5-20251001', outputTokens: million }), 5)
  assert.equal(cost({ ...zero, model: 'claude-haiku-5-5', inputTokens: million }), 0.1)
  assert.equal(cost({ ...zero, model: 'claude-haiku-5-5', longContext: true, inputTokens: million }), 0.5)
  // longContext só muda o preço onde a tabela tem faixa.
  assert.equal(cost({ ...zero, model: 'claude-opus-5-5', longContext: true, inputTokens: million }), 4)
  for (const unknown of ['gpt-6.3-astra', 'claude-opus-9', 'claude-novo-5-5', 'gemini-3'])
    assert.equal(cost({ ...zero, model: unknown, inputTokens: million }), null)

  const total = summarize(
    [
      { ...zero, model: 'claude-fable-5-2', inputTokens: 1000, outputTokens: 500 },
      { ...zero, model: 'gpt-6.3-astra', inputTokens: 10, outputTokens: 5 },
    ],
    'claude-code-transcript',
    new Date('2026-12-21T12:00:00Z'),
  )
  assert.equal(total.inputTokens, 1010)
  assert.equal(total.outputTokens, 505)
  assert.equal(total.costUsd, 0.028)
  assert.deepEqual(
    total.models.map((m) => m.costUsd),
    [0.028, null],
  )
  assert.equal(summarize([{ ...zero, model: 'x' }], 'claude-code-transcript').costUsd, null)
})

test('transcript do Claude Code conta cada resposta uma vez e ignora o resto', () => {
  const usage = {
    input_tokens: 2,
    output_tokens: 100,
    cache_read_input_tokens: 5000,
    cache_creation_input_tokens: 300,
    cache_creation: { ephemeral_1h_input_tokens: 200, ephemeral_5m_input_tokens: 100 },
  }
  const turns = claudeTurns([
    line('m1', '2026-12-21T10:00:00Z', 'claude-fable-5-2', usage),
    // Mesma resposta, outro bloco de conteúdo.
    line('m1', '2026-12-21T10:00:01Z', 'claude-fable-5-2', usage),
    line('m2', '2026-12-21T10:05:00Z', 'claude-haiku-5-5', { input_tokens: 150_000, output_tokens: 10 }),
    line('m3', '2026-12-21T10:06:00Z', 'claude-haiku-5-5', { input_tokens: 10, output_tokens: 10 }),
    line('m4', '2026-12-21T10:07:00Z', '<synthetic>', { input_tokens: 9, output_tokens: 9 }),
    line('m5', '2026-12-21T10:07:00Z', 'claude-fable-5-2', usage, 'user'),
    line('m6', 'sem data', 'claude-fable-5-2', usage),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-21T10:00:00Z', message: { id: 'm7' } }),
    '{"usage": quebrado',
    '',
  ])
  assert.equal(turns.length, 3)
  assert.deepEqual(byModel(turns), [
    {
      model: 'claude-fable-5-2',
      inputTokens: 2,
      outputTokens: 100,
      cacheReadTokens: 5000,
      cacheWriteTokens: 300,
      cacheWrite1hTokens: 200,
    },
    {
      model: 'claude-haiku-5-5',
      longContext: true,
      inputTokens: 150_000,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0,
    },
    {
      model: 'claude-haiku-5-5',
      inputTokens: 10,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0,
    },
  ])

  // Cada resposta vai para a execução aberta na hora; fora de tarefa, para nenhuma.
  const run = (id: string, startedAt: string, endedAt: string | null) =>
    ({ id, startedAt, endedAt }) as Session
  const first = run('a', '2026-12-21T09:59:00Z', '2026-12-21T10:01:00Z')
  const last = run('b', '2026-12-21T10:05:30Z', null)
  const split = bySession([first, last], turns)
  assert.deepEqual(
    [...split].map(([s, used]) => [s.id, used.length]),
    [
      ['a', 1],
      ['b', 1],
    ],
  )
})
