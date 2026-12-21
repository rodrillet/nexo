import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Brief } from '../server/store-support.js'
import type { Project, Task } from '../server/types.js'

const uri = process.env.NEXO_MCP_TEST_URL

test(
  'o MCP cobra pendências, aponta tarefas paradas, explica a distribuição e responde curto',
  { skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.', timeout: 45000 },
  async () => {
    const url = new URL(uri!)
    const namespace = 'nexo_brain_' + randomUUID().replaceAll('-', '')
    const db = new Postgres({ connectionString: url.href })
    await db.connect()
    await db.query('CREATE SCHEMA ' + namespace)
    url.searchParams.set('options', '-c search_path=' + namespace)
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ['--import', 'tsx', 'server/mcp.ts'],
          env: { NEXO_DATABASE_URL: url.href, NEXO_SSH_HOST: '', PATH: process.env.PATH ?? '' },
        }),
      )
      const raw = async (name: string, args: Record<string, unknown>) => {
        const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
        const result = response.content[0]
        assert.equal(result?.type, 'text')
        if (response.isError) throw new Error(result.text)
        return result.text
      }
      const call = async <T>(name: string, args: Record<string, unknown>) =>
        JSON.parse(await raw(name, args)) as T
      const { id: projectId } = await call<Project>('create_project', { key: 'CRB', name: 'Cérebro' })

      // Resposta curta por padrão: quem escreveu já tem o conteúdo. Medição em caracteres
      // (cerca de 4 por token) contra o cartão inteiro.
      const body = { projectId, title: 'Comum', description: 'Contexto longo. '.repeat(120), actor: 'Ana' }
      const short = await raw('create_task', body)
      const long = await raw('create_task', { ...body, title: 'Comum 2', compact: false })
      assert.equal('description' in JSON.parse(short), false)
      assert.ok(short.length < long.length * 0.2, `curta ${short.length} x inteira ${long.length}`)
      const common = JSON.parse(short) as Task
      const urgent = await call<Task>('create_task', {
        projectId,
        title: 'Urgente',
        priority: 'urgent',
        actor: 'Ana',
      })
      await call('create_task', { projectId, title: 'Depende', dependsOn: [urgent.id], actor: 'Ana' })
      await call('create_task', { projectId, title: 'De outro', assignee: 'Bia', actor: 'Ana' })

      // O claim explica a regra, o que ficou para trás e a carga do agente.
      type Claimed = Task & {
        distribution: { rule: string; skipped: Record<string, number>; load: number; remaining: number }
      }
      const first = await call<Claimed>('claim_next', { projectId, agent: 'Ana', model: 'm' })
      assert.equal(first.id, urgent.id)
      assert.match(first.distribution.rule, /^Urgente/)
      assert.deepEqual(first.distribution.skipped, { dependencies: 1, assigned: 1 })
      assert.equal(first.distribution.load, 1)
      assert.equal(first.distribution.remaining, 2)
      const again = await call<Claimed>('claim_next', { projectId, agent: 'Ana', model: 'm', compact: true })
      assert.match(again.distribution.rule, /^Retomada/)

      // O brief de outra tarefa cobra o que o agente deixou aberto.
      const brief = await call<Brief>('get_brief', { projectId, agent: 'Ana', taskId: common.id })
      assert.deepEqual(
        brief.pending.map((t) => [t.key, t.status]),
        [['CRB-3', 'doing']],
      )
      assert.deepEqual(brief.stalled, [])

      // Em andamento sem sessão viva há mais de 30 minutos: parada.
      await call('release_session', { taskId: urgent.id })
      await db.query(
        `UPDATE ${namespace}.nexo_sessions SET "lastSeenAt"=now()-interval '2 hours',"endedAt"=now()-interval '2 hours'`,
      )
      await db.query(`UPDATE ${namespace}.nexo_tasks SET "updatedAt"=now()-interval '2 hours' WHERE id=$1`, [
        urgent.id,
      ])
      const later = await call<Brief>('get_brief', { projectId, agent: 'Bia' })
      assert.deepEqual(
        later.stalled.map((t) => [t.key, t.assignee, t.reason, t.idleHours]),
        [['CRB-3', 'Ana', 'no_session', 2]],
      )
      assert.deepEqual(later.pending, [])
    } finally {
      await client.close()
      try {
        await db.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE')
      } finally {
        await db.end()
      }
    }
  },
)
