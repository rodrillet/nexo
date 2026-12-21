import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Pool } from 'pg'
import { createMcpServer } from '../server/mcp-tools.js'
import { Store } from '../server/store.js'
import type { Agent, Task } from '../server/types.js'

// As escritas pelo MCP respondem curto por padrão; estes testes conferem o cartão inteiro.
const full = (name: string, args: object): Record<string, unknown> =>
  ['create_task', 'update_task', 'handoff_task'].includes(name) ? { compact: false, ...args } : { ...args }

const connectionString = process.env.NEXO_TEST_DATABASE_URL

test('Antigravity no PostgreSQL e no MCP', { skip: !connectionString, timeout: 30000 }, async (t) => {
  const schema = 'nexo_agy_' + randomUUID().replaceAll('-', '')
  const admin = new Pool({ connectionString })
  await admin.query('CREATE SCHEMA ' + schema)
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
  const store = new Store(pool)
  const db = { pool, store, close: () => pool.end() }
  const clients: (() => Promise<void>)[] = []
  t.after(async () => {
    await Promise.all(clients.map((close) => close()))
    await db.close()
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })

  async function connect(name: string) {
    const client = new Client({ name, version: '1.0' })
    const endpoint = createMcpServer(async () => db)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await endpoint.server.connect(a)
    clients.push(async () => {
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

  await store.migrate()
  await t.test('Migração da versão 0.5.0 preserva agentes e políticas em aberturas simultâneas', async () => {
    await pool.query(`ALTER TABLE nexo_agents DROP CONSTRAINT nexo_agents_provider_check,
      ADD CONSTRAINT nexo_agents_provider_check CHECK (provider IN
        ('Codex','Claude','Gemini','Grokbot','Grok','Cursor','Copilot','Outro'));
      -- Um banco da 0.5.0 ainda não tem o registro de migrações.
      DROP TABLE nexo_schema_migrations`)
    const { id: projectId } = await store.createProject({
      key: 'OLD',
      name: 'Legado',
      allowedProviders: ['Gemini'],
    })
    const existing = await store.createAgent({ projectId, name: 'Íris', provider: 'Gemini' })
    await Promise.all([store.migrate(), store.migrate()])
    assert.deepEqual(await store.listAgents({ projectId }), [existing])
    assert.deepEqual(
      (await store.board(projectId)).projects.find((p) => p.id === projectId)?.allowedProviders,
      ['Gemini'],
    )
    const agent = await store.createAgent({ projectId, name: 'Aurora', provider: 'Antigravity' })
    await store.migrate()
    assert.deepEqual(await store.createAgent(agent), agent)
    await assert.rejects(store.createAgent({ ...existing, provider: 'Antigravity' }), { status: 409 })
    await assert.rejects(
      pool.query('UPDATE nexo_agents SET provider=$1 WHERE id=$2', ['Desconhecido', agent.id]),
      { code: '23514' },
    )
  })

  await t.test(
    'O cliente MCP do Antigravity e seus aliases mantêm o nome escolhido pelo orquestrador',
    async () => {
      const { id: projectId } = await store.createProject({
        key: 'AGY',
        name: 'Clientes',
        allowedProviders: ['Antigravity'],
      })
      for (const [name, client] of [
        ['Aurora', 'antigravity'],
        ['Nova', 'agy'],
        ['Gaia', 'antigravity-client'],
      ]) {
        const call = await connect(client)
        const task = await call('create_task', { projectId, title: 'Revisar', actor: name })
        assert.equal(task.createdBy, name)
        assert.equal(
          (await store.listAgents({ projectId })).find((a) => a.name === name)?.provider,
          'Antigravity',
        )
      }
      for (const client of ['Gemini CLI', 'MagyTool', 'NotAntigravityXYZ']) {
        const call = await connect(client)
        await assert.rejects(
          call('create_task', { projectId, title: 'Indevida', actor: 'Íris' }),
          /Provedor não autorizado/,
        )
      }
    },
  )

  await t.test(
    'Handoff de Codex para Antigravity conserva a autoria e impede aceite pelo Gemini',
    async () => {
      const { id: projectId, version } = await store.createProject({ key: 'REV', name: 'Revisão' })
      const codex = await connect('Codex CLI')
      const agy = await connect('antigravity-client')
      const gemini = await connect('Gemini CLI')
      await codex('create_agent', { projectId, name: 'Vega', provider: 'Codex' })
      const agent = await agy<Agent>('create_agent', { projectId, name: 'Aurora', provider: 'Antigravity' })
      assert.equal(agent.provider, 'Antigravity')
      await store.updateProject({
        projectId,
        version,
        allowedAgents: ['Vega', 'Aurora'],
        allowedProviders: ['Codex', 'Antigravity'],
      })
      await store.createTask({ projectId, title: 'Conferir entrega' })
      const started = await codex('claim_next', { projectId, agent: 'Vega' })
      const taskId = started.id
      const pending = await codex('handoff_task', {
        taskId,
        agent: 'Vega',
        toAgent: 'Aurora',
        version: started.version,
        handoff: 'Validar a revisão.',
      })
      const input = { taskId, agent: 'Aurora', version: pending.version }
      await assert.rejects(gemini('accept_handoff', input), /Provedor não autorizado/)
      const accepted = await agy('accept_handoff', {
        ...input,
        model: 'modelo-teste',
        clientSessionId: 'conversa-teste',
      })
      assert.equal(accepted.lastAgent, 'Aurora')
      assert.equal(accepted.startedSessionId, started.startedSessionId)
      const { sessions, activity } = await store.getTask({ taskId })
      const active = sessions.filter((s) => s.active)
      assert.equal(active.length, 1)
      assert.equal(active[0].agent, 'Aurora')
      assert.equal(active[0].client, 'antigravity-client')
      assert.equal(active[0].externalId, 'conversa-teste')
      assert.equal(active[0].model, 'modelo-teste')
      const acceptance = activity.find((a) => a.eventKind === 'accept')
      assert.equal(acceptance?.fromAgent, 'Vega')
      assert.equal(acceptance?.toAgent, 'Aurora')
      assert.equal(acceptance?.sessionId, active[0].id)
    },
  )
})
