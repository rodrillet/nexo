import assert from 'node:assert/strict'
import test from 'node:test'
import type { GitEvent } from '../server/github-events.js'
import type { Session } from '../server/types.js'
import { trace } from '../web/trace.js'

const session = (agent: string, from: string, to: string | null, environment: string | null): Session => ({
  id: agent + from,
  processId: 'p',
  taskId: 't',
  agent,
  client: 'claude-code',
  externalId: null,
  environment,
  startedAt: from,
  lastSeenAt: to ?? from,
  endedAt: to,
  active: to === null,
})
const event = (
  kind: GitEvent['kind'],
  ref: string,
  createdAt: string,
  extra: Partial<GitEvent> = {},
): GitEvent => ({
  id: ref,
  taskId: 't',
  kind,
  title: ref,
  url: 'https://github.com/x/y/' + ref,
  ref,
  author: 'octo',
  state: null,
  createdAt,
  ...extra,
})

test('o rastro do GitHub ordena os passos e assina com a execução do momento', () => {
  const sessions = [
    // Quem só criou a tarefa não assina nada.
    session('Criador', '2026-12-21T09:00:00Z', '2026-12-21T09:00:00Z', 'Orca'),
    session('Ana', '2026-12-21T10:00:00Z', '2026-12-21T10:30:00Z', 'Orca'),
    session('Bia', '2026-12-21T12:00:00Z', '2026-12-21T12:20:00Z', null),
  ]
  const steps = trace(
    [
      event('pr', '#7', '2026-12-21T10:20:00Z', {
        state: 'merged',
        history: [
          { state: 'open', at: '2026-12-21T10:20:00Z' },
          { state: 'merged', at: '2026-12-21T12:22:00Z' },
        ],
      }),
      event('commit', 'abc1234', '2026-12-21T10:10:00Z'),
      event('issue', '#6', '2026-12-21T09:00:30Z', { state: 'open' }),
      event('commit', 'def5678', '2026-12-21T11:15:00Z'),
    ],
    sessions,
  )
  assert.deepEqual(
    steps.map((s) => [s.ref, s.state, s.agent, s.origin]),
    [
      ['#6', 'open', undefined, undefined],
      ['abc1234', null, 'Ana', 'Orca'],
      ['#7', 'open', 'Ana', 'Orca'],
      // Entre execuções: fica só o autor do GitHub.
      ['def5678', null, undefined, undefined],
      // O merge chega logo depois de a execução terminar.
      ['#7', 'merged', 'Bia', 'claude-code'],
    ],
  )
  assert.equal(steps[3].author, 'octo')
})
