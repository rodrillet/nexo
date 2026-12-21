import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Pool } from 'pg'
import { gateFor, migrateAccess, type Access } from '../server/access.js'
import { createMcpServer } from '../server/mcp-tools.js'
import { Store } from '../server/store.js'
import type { Task } from '../server/types.js'

// As escritas pelo MCP respondem curto por padrão; estes testes conferem o cartão inteiro.
const full = (name: string, args: object): Record<string, unknown> =>
  ['create_task', 'update_task', 'handoff_task'].includes(name) ? { compact: false, ...args } : { ...args }

const connectionString = process.env.NEXO_TEST_DATABASE_URL

test('Transferências de execução pelo MCP', { skip: !connectionString, timeout: 30000 }, async (t) => {
  const schema = 'nexo_handoff_' + randomUUID().replaceAll('-', '')
  const admin = new Pool({ connectionString })
  await admin.query('CREATE SCHEMA ' + schema)
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
  const store = new Store(pool)
  const db = { store, pool, close: () => pool.end() }
  const sessions: (() => Promise<void>)[] = []
  t.after(async () => {
    await Promise.all(sessions.map((close) => close()))
    await db.close()
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })
  await Promise.all([store.migrate(), store.migrate()])
  await migrateAccess(pool)

  async function connect(name: string, gate?: Access, model?: string) {
    const client = new Client({ name, version: '1.0' })
    const endpoint = createMcpServer(async () => db, undefined, undefined, gate && gateFor(db, gate), model)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await endpoint.server.connect(a)
    sessions.push(async () => {
      await client.close()
      await endpoint.dispose()
    })
    await client.connect(b)
    return async <T = Task>(name: string, input: Record<string, unknown>) => {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: full(name, input) }))
      const block = result.content[0]
      assert.equal(block.type, 'text')
      if (result.isError) throw Error(block.text)
      return JSON.parse(block.text) as T
    }
  }

  await t.test(
    'Aceite concorrente, modelo por evento, devolução e retomada preservam a primeira sessão',
    async () => {
      const { id: projectId } = await store.createProject({ key: 'RUN', name: 'Transferências' })
      const codex = await connect('Codex CLI', undefined, 'modelo-teste-a')
      const claude = await connect('Claude Code')
      const other = await connect('Claude Code')
      for (const [name, provider] of [
        ['Vega', 'Codex'],
        ['Lua', 'Claude'],
      ]) {
        await codex('create_agent', { projectId, name, provider })
      }
      await codex('create_task', {
        projectId,
        title: 'Entrega',
        actor: 'Vega',
        description: 'D'.repeat(12000),
        steps: [
          { title: 'Ler', done: true },
          { title: 'Revisar', done: false },
        ],
      })
      await codex('create_task', { projectId, title: 'Mais tarde', actor: 'Vega' })
      const initial = await store.brief({ projectId, agent: 'Vega' })
      assert.ok(initial.task?.truncated)
      assert.equal(initial.task.context.length, 800)
      assert.equal(initial.nextAction, 'claim_next')
      const started = await codex('claim_next', {
        projectId,
        agent: 'Vega',
        clientSessionId: 'teste-inicial',
      })
      const taskId = started.id
      assert.ok(started.startedSessionId)
      const edited = await codex('update_task', {
        taskId,
        version: started.version,
        handoff: 'Notas iniciais',
        priority: 'high',
        model: 'modelo-teste-b',
      })
      const timed = await codex('start_timer', { taskId, version: edited.version })
      const transfer = {
        taskId,
        agent: 'Vega',
        toAgent: 'Lua',
        version: timed.version,
        handoff: 'Migração pronta. Revisar os dados.',
      }
      await assert.rejects(claude('handoff_task', transfer), /conexão/)
      await assert.rejects(store.handoffTask(transfer), /Libere a sessão/)
      await assert.rejects(codex('handoff_task', { ...transfer, toAgent: 'Vega' }), /outro agente/)
      await assert.rejects(codex('handoff_task', { ...transfer, toAgent: 'Desconhecido' }), /Cadastre/)
      await assert.rejects(codex('handoff_task', { ...transfer, version: 1 }), /versão/)
      const pending = await codex('handoff_task', { ...transfer, model: 'modelo-teste-c' })
      assert.equal(pending.assignee, 'Lua')
      assert.equal(pending.lastAgent, 'Vega')
      assert.equal(pending.handoffFrom, 'Vega')
      assert.equal(pending.handoffPending, true)
      assert.equal(pending.timerStartedAt, null)
      assert.ok(pending.elapsedSeconds > 0)
      assert.equal((await store.metrics({ projectId })).activeSessions, 0)
      const context = await store.context({ projectId, agent: 'Lua' })
      assert.equal(context.current, null)
      assert.equal(context.next?.id, taskId)
      await assert.rejects(store.context({ projectId, taskId, agent: 'Vega' }), { status: 404 })
      assert.notEqual((await store.context({ projectId, agent: 'Vega' })).next?.id, taskId)
      const brief = await claude<Awaited<ReturnType<Store['brief']>>>('get_brief', {
        projectId,
        agent: 'Lua',
      })
      assert.equal(brief.nextAction, 'accept_handoff')
      assert.equal(brief.task?.context, transfer.handoff)
      assert.equal(brief.task.nextStep, 'Revisar')
      assert.equal(brief.task.stepsDone, 1)
      assert.equal(brief.task.activeAgent, null)
      assert.ok(JSON.stringify(brief).length < 700)
      const accept = { taskId, agent: 'Lua', version: pending.version, model: 'modelo-teste-d' }
      await assert.rejects(codex('accept_handoff', { ...accept, agent: 'Vega' }), /transferência/)
      await assert.rejects(
        claude('update_task', { taskId, version: pending.version, status: 'done' }),
        /Aceite/,
      )
      await assert.rejects(claude('start_timer', { taskId, version: pending.version }), /Aceite/)
      await assert.rejects(store.acceptHandoff(accept), { status: 400 })
      const clients = [claude, other]
      const attempts = await Promise.allSettled(
        clients.map((invoke, i) =>
          invoke('accept_handoff', { ...accept, clientSessionId: 'teste-destino-' + i }),
        ),
      )
      const winner = attempts.findIndex((result) => result.status === 'fulfilled')
      assert.equal(attempts.filter((result) => result.status === 'rejected').length, 1)
      const accepted = attempts[winner]
      assert.equal(accepted.status, 'fulfilled')
      assert.equal(accepted.value.handoffPending, false)
      assert.equal(accepted.value.startedSessionId, started.startedSessionId)
      const received = await store.getTask({ taskId })
      assert.equal(received.sessions.filter((s) => s.active).length, 1)
      assert.equal(received.sessions.find((s) => s.active)?.externalId, 'teste-destino-' + winner)
      assert.equal(received.sessions.find((s) => s.id === started.startedSessionId)?.model, 'modelo-teste-c')
      const returned = await clients[winner]('handoff_task', {
        taskId,
        version: accepted.value.version,
        agent: 'Lua',
        toAgent: 'Vega',
        handoff: 'Revisão concluída. Publicar.',
      })
      assert.equal(returned.handoffFrom, 'Lua')
      const resumed = await codex('claim_next', { projectId, agent: 'Vega', compact: true })
      assert.equal('description' in resumed, false)
      assert.equal('steps' in resumed, false)
      assert.equal(resumed.id, taskId)
      assert.equal(resumed.handoffPending, false)
      assert.equal(resumed.version, returned.version + 1)
      await codex('release_session', { taskId })
      const { activity, sessions } = await store.getTask({ taskId })
      assert.equal(sessions.filter((s) => s.active).length, 0)
      assert.deepEqual(
        activity.map((a) => a.eventKind),
        ['release', 'accept', 'return', 'accept', 'handoff', 'update', 'claim', 'create'],
      )
      const sent = activity.find((a) => a.eventKind === 'handoff')!
      assert.equal(sent.sessionId, started.startedSessionId)
      assert.equal(sent.previousHandoff, 'Notas iniciais')
      assert.equal(sent.summary, transfer.handoff)
      assert.equal(sent.fromAgent, 'Vega')
      assert.equal(sent.toAgent, 'Lua')
      assert.equal(sent.model, 'modelo-teste-c')
      assert.equal(activity.find((a) => a.eventKind === 'claim')?.model, 'modelo-teste-a')
      const changed = activity.find((a) => a.eventKind === 'update')!
      assert.deepEqual(changed.changes, ['priority', 'handoff'])
      assert.equal(changed.model, 'modelo-teste-b')
      assert.equal(activity.find((a) => a.eventKind === 'return')?.model, 'modelo-teste-d')
    },
  )

  await t.test(
    'Convites não forjam autoria, cruzam projetos ou dispensam a política de destino',
    async () => {
      const p = await store.createProject({ name: 'Área restrita', key: 'AUTH' })
      const projectId = p.id
      const foreign = await store.createProject({ name: 'Outro', key: 'EXT' })
      const foreignTask = await store.createTask({ projectId: foreign.id, title: 'Externo' })
      const task = await store.createTask({ projectId, title: 'Trabalho' })
      const taskId = task.id
      for (const name of ['Vega', 'Lua', 'Sol'])
        await store.createAgent({ projectId, name, provider: 'Claude' })
      await store.updateProject({ projectId, version: p.version, allowedAgents: ['Vega', 'Lua'] })
      const invite = (name: string) =>
        connect('Cliente de teste', {
          id: randomUUID(),
          name,
          projectId,
          role: 'agent',
          expiresAt: '2099-01-01',
          revokedAt: null,
        })
      const a = await invite('Vega')
      const b = await invite('Lua')
      const current = await a('claim_next', { projectId, agent: 'Lua' })
      assert.equal(current.assignee, 'Vega')
      await assert.rejects(a('get_brief', { projectId, agent: 'Vega', taskId: foreignTask.id }), /negado/)
      await assert.rejects(store.brief({ projectId, agent: 'Vega', taskId: foreignTask.id }), { status: 404 })
      const request = {
        taskId,
        agent: 'Lua',
        actor: 'Falso',
        toAgent: 'Lua',
        version: current.version,
        handoff: 'Entregar.',
      }
      await assert.rejects(a('handoff_task', { ...request, toAgent: 'Sol' }), /autorizado/)
      await assert.rejects(b('handoff_task', request), /pertence/)
      const sent = await a('handoff_task', request)
      await assert.rejects(a('accept_handoff', { taskId, agent: 'Lua', version: sent.version }), /pertence/)
      const accepted = await b('accept_handoff', { taskId, agent: 'Vega', version: sent.version })
      assert.equal(accepted.assignee, 'Lua')
      await b('release_session', { taskId })
      const { activity } = await store.getTask({ taskId })
      assert.deepEqual(
        activity.slice(0, 3).map((a) => [a.actor, a.model]),
        [
          ['Lua', null],
          ['Lua', null],
          ['Vega', null],
        ],
      )
      const pending = await store.handoffTask({
        taskId,
        version: accepted.version,
        actor: 'Pessoa',
        agent: 'Lua',
        toAgent: 'Vega',
        handoff: 'Revisar.',
      })
      const desktopEvent = (await store.getTask({ taskId })).activity[0]
      assert.equal(desktopEvent.actor, 'Pessoa')
      assert.equal(desktopEvent.sessionId, null)
      assert.equal(desktopEvent.fromAgent, 'Lua')
      const moved = await store.updateTask({ taskId, version: pending.version, status: 'todo' })
      assert.equal(moved.handoffPending, false)
      assert.equal(moved.handoffFrom, null)
      assert.equal(
        (await pool.query("SELECT * FROM nexo_audit WHERE operation='accept_handoff' AND outcome='ok'"))
          .rowCount,
        1,
      )
    },
  )

  await t.test(
    'Arquivar encerra sessões e bloqueia edições até desarquivar, sem contornar bloqueios',
    async () => {
      const { id: projectId, version } = await store.createProject({ key: 'ARC', name: 'Arquivo' })
      const agent = await connect('Codex CLI')
      const current = await agent('create_task', {
        projectId,
        title: 'Temporizador',
        actor: 'Vega',
        status: 'doing',
      })
      const taskId = current.id
      await agent('start_timer', { taskId, version: current.version })
      await assert.rejects(agent('update_project', { projectId, version, archived: true }), /proprietário/)
      await assert.rejects(store.updateProject({ projectId, version, archived: true, locked: false }), {
        status: 400,
      })
      const archived = await store.updateProject({ projectId, version, archived: true, actor: 'Pessoa' })
      assert.equal(archived.locked, true)
      assert.equal(archived.archived, true)
      assert.equal((await store.board(projectId)).projects.find((p) => p.id === projectId)?.archived, true)
      assert.equal((await store.getTask({ taskId })).task.timerStartedAt, null)
      assert.equal((await store.metrics({ projectId })).activeSessions, 0)
      await assert.rejects(
        store.updateProject({ projectId, version: archived.version, locked: false }),
        /Desarquive/,
      )
      await assert.rejects(store.createTask({ projectId, title: 'Descartada' }), /arquivado/)
      await assert.rejects(agent('claim_next', { projectId, agent: 'Vega' }), /arquivado/)
      const restored = await store.updateProject({ projectId, version: archived.version, archived: false })
      assert.equal(restored.locked, false)
      assert.equal(restored.archived, false)
      const locked = await store.updateProject({ projectId, version: restored.version, locked: true })
      for (const archived of [true, false])
        await assert.rejects(store.updateProject({ projectId, version: locked.version, archived }), {
          status: 409,
        })
      assert.equal((await store.board(projectId)).projects.find((p) => p.id === projectId)?.locked, true)
    },
  )
})
