import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Agent, Project, Session, Task } from '../server/types.js'

const uri = process.env.NEXO_MCP_TEST_URL

async function invoke<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
  const first = response.content[0]
  assert.equal(first?.type, 'text')
  if (response.isError) throw Error(first.text)
  return JSON.parse(first.text) as T
}

test(
  'MCP HTTP autentica o cliente, encerra a execução e mantém o contexto entre conexões',
  {
    skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.',
    timeout: 45000,
  },
  async (t) => {
    const url = new URL(uri!)
    const host = url.searchParams.get('host') ?? url.hostname
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'))
    const namespace = 'nexo_http_' + randomUUID().replaceAll('-', '')
    const admin = new Postgres({ connectionString: url.href })
    await admin.connect()
    await admin.query('CREATE SCHEMA ' + namespace)
    url.searchParams.set('options', '-c search_path=' + namespace)
    const home = await mkdtemp(join(tmpdir(), 'nexo-test-mcp-'))
    const env = { NEXO_HOME: home, NEXO_DATABASE_URL: url.href, NEXO_SSH_HOST: '', NEXO_MCP_PORT: '0' }
    const before = Object.entries(env).map(([key]) => [key, process.env[key]] as const)
    Object.assign(process.env, env)
    t.after(async () => {
      for (const [key, value] of before) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(home, { recursive: true, force: true })
      try {
        await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      } finally {
        await admin.end()
      }
    })

    // Import only after selecting a disposable configuration and token directory.
    const { database } = await import('../server/connection.js')
    const { localMcp } = await import('../server/local-mcp.js')
    const db = await database()
    try {
      const endpoint = await localMcp(db)
      try {
        const authorization = 'Bearer ' + endpoint.token
        const rejected = await fetch(endpoint.url, { method: 'POST' })
        assert.equal(rejected.status, 401)
        const origin = await fetch(endpoint.url, {
          headers: { authorization, origin: 'https://example.org' },
        })
        assert.equal(origin.status, 403)

        async function connect<T>(fn: (client: Client) => Promise<T>) {
          const client = new Client({ name: 'Codex CLI', version: '1.0.0' })
          const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), {
            requestInit: { headers: { authorization } },
          })
          try {
            await client.connect(transport)
            const result = await fn(client)
            await transport.terminateSession()
            return result
          } finally {
            await client.close()
          }
        }

        const agent = 'Litografia'
        const { projectId, taskId, owner } = await connect(async (client) => {
          assert.equal((await client.listTools()).tools.length, 44)
          assert.match(client.getInstructions() ?? '', /create_agent/)
          const { id: projectId } = await invoke<Project>(client, 'create_project', {
            key: 'HTTP',
            name: 'Sessão HTTP',
          })
          const named = await invoke<Agent>(client, 'create_agent', {
            projectId,
            name: agent,
            provider: 'Codex',
          })
          assert.equal(named.name, agent)
          const { id: taskId } = await invoke<Task>(client, 'create_task', {
            projectId,
            title: 'Primeira tarefa',
            color: '#8844AA',
            steps: [{ title: 'Verificar', done: false }],
            assignee: agent,
            actor: 'Orquestrador',
            clientSessionId: 'sessao-01',
          })
          const task = await invoke<Task>(client, 'claim_next', {
            projectId,
            agent,
            clientSessionId: 'sessao-01',
          })
          assert.equal(task.id, taskId)
          assert.equal(task.createdBy, 'Orquestrador')
          assert.ok(task.startedAt)
          assert.equal(task.color, '#8844AA')
          await invoke<Task>(client, 'update_task', {
            taskId,
            version: task.version,
            handoff: 'Revisar checklist',
            steps: [{ title: 'Verificar', done: true }],
          })
          const [owner] = await invoke<Session[]>(client, 'list_sessions', { projectId, taskId })
          assert.equal(owner.externalId, 'sessao-01')
          assert.equal(owner.agent, agent)
          assert.ok(owner.active)
          assert.equal(owner.id, task.startedSessionId)
          return { projectId, taskId, owner }
        })
        const recent = await db.store.listSessions({ projectId, taskId })
        assert.ok(recent.every((s) => !s.active && s.endedAt))
        await connect(async (client) => {
          const resumed = await invoke<Task>(client, 'claim_next', {
            projectId,
            agent,
            clientSessionId: 'sessao-02',
          })
          assert.equal(resumed.id, taskId)
          assert.equal(resumed.steps[0].done, true)
          assert.equal(resumed.handoff, 'Revisar checklist')
          assert.equal(resumed.startedSessionId, owner.id)
          const [latest] = await invoke<Session[]>(client, 'list_sessions', { projectId, taskId })
          assert.notEqual(latest.processId, owner.processId)
          assert.equal(latest.externalId, 'sessao-02')
          await invoke(client, 'release_session', { taskId })
          const sessions = await invoke<Session[]>(client, 'list_sessions', { projectId, taskId })
          assert.ok(sessions.every((s) => !s.active && s.endedAt))
        })
      } finally {
        await endpoint.close()
      }
    } finally {
      await db.close()
    }
  },
)
