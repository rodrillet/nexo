import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema, ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Project, Session, Task } from '../server/types.js'

const uri = process.env.NEXO_MCP_TEST_URL
type Identify = { identify?: { missing: string[]; tool: string } }

async function connect(url: string, name: string, elicit?: (message: string) => string) {
  const client = new Client({ name, version: '1.0.0' }, { capabilities: elicit ? { elicitation: {} } : {} })
  if (elicit)
    client.setRequestHandler(ElicitRequestSchema, (request) => ({
      action: 'accept',
      content: { origin: elicit(request.params.message) },
    }))
  // Sem TERM_PROGRAM nem variáveis de orquestrador: o ambiente não identifica nada.
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'server/mcp.ts'],
      env: { NEXO_DATABASE_URL: url, NEXO_SSH_HOST: '', PATH: process.env.PATH ?? '' },
    }),
  )
  const call = async <T>(tool: string, args: Record<string, unknown>) => {
    const response = CallToolResultSchema.parse(await client.callTool({ name: tool, arguments: args }))
    const result = response.content[0]
    assert.equal(result?.type, 'text')
    if (response.isError) throw new Error(result.text)
    return JSON.parse(result.text) as T
  }
  return { client, call }
}

test(
  'sessão sem identificação pede os dados ao modelo e grava o que ele declara',
  { skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.', timeout: 45000 },
  async () => {
    const url = new URL(uri!)
    const namespace = 'nexo_id_' + randomUUID().replaceAll('-', '')
    const db = new Postgres({ connectionString: url.href })
    await db.connect()
    await db.query('CREATE SCHEMA ' + namespace)
    url.searchParams.set('options', '-c search_path=' + namespace)
    const sessions = async (call: Awaited<ReturnType<typeof connect>>['call'], projectId: string) =>
      call<Session[]>('list_sessions', { projectId })
    try {
      // Cliente genérico: nada vem do ambiente nem do nome.
      const plain = await connect(url.href, 'cliente-generico')
      let projectId: string
      try {
        const project = await plain.call<Project>('create_project', { key: 'IDN', name: 'Identificação' })
        projectId = project.id
        for (const title of ['Primeira', 'Segunda', 'Terceira'])
          await plain.call<Task>('create_task', { projectId, title, actor: 'Agente' })
        const brief = await plain.call<Identify>('get_brief', { projectId, agent: 'Agente' })
        assert.deepEqual(brief.identify?.missing, ['provider', 'model', 'origin'])
        const claimed = await plain.call<Identify & { task?: Task }>('claim_next', {
          projectId,
          agent: 'Agente',
        })
        assert.equal(claimed.identify?.tool, 'identify_session')
        assert.deepEqual(claimed.identify?.missing, ['provider', 'model', 'origin'])
        await assert.rejects(plain.call('identify_session', {}), /Valor inválido/)
        const told = await plain.call<{ sessions: number; origin: string }>('identify_session', {
          provider: 'OpenAI',
          model: 'gpt-teste',
          origin: 'ChatGPT',
        })
        assert.equal(told.sessions, 1)
        assert.equal(told.origin, 'ChatGPT')
        const [first] = await sessions(plain.call, projectId)
        assert.deepEqual(
          [first.provider, first.model, first.environment, first.externalId],
          ['OpenAI', 'gpt-teste', 'ChatGPT', null],
        )
        // Depois de identificada, a conexão não pede de novo e a próxima execução herda os dados.
        await plain.call('release_session', { taskId: first.taskId })
        const again = await plain.call<Identify>('claim_next', { projectId, agent: 'Agente' })
        assert.equal(again.identify, undefined)
      } finally {
        await plain.client.close()
      }

      // O nome do cliente basta para a origem; modelo informado na chamada não é pedido.
      const cursor = await connect(url.href, 'cursor-vscode')
      try {
        const claimed = await cursor.call<Identify>('claim_next', {
          projectId,
          agent: 'Cursor',
          model: 'modelo-do-cursor',
        })
        assert.equal(claimed.identify, undefined)
        const mine = (await sessions(cursor.call, projectId)).find((s) => s.agent === 'Cursor')
        assert.equal(mine?.environment, 'Cursor')
        assert.equal(mine?.model, 'modelo-do-cursor')
      } finally {
        await cursor.client.close()
      }

      // Com elicitação, a pessoa responde a origem e a sessão aberta recebe o valor.
      let asked = ''
      const desk = await connect(url.href, 'cliente-com-formulario', (message) => {
        asked = message
        return ' T3 Code '
      })
      try {
        await desk.call('claim_next', { projectId, agent: 'Outro agente', model: 'modelo-x' })
        let mine: Session | undefined
        for (let i = 0; i < 50 && !mine?.environment; i++) {
          await new Promise((done) => setTimeout(done, 100))
          mine = (await sessions(desk.call, projectId)).find((s) => s.agent === 'Outro agente')
        }
        assert.match(asked, /Em qual app/)
        assert.equal(mine?.environment, 'T3 Code')
      } finally {
        await desk.client.close()
      }
    } finally {
      try {
        await db.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE')
      } finally {
        await db.end()
      }
    }
  },
)
