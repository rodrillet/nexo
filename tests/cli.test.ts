import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Brief } from '../server/store-support.js'
import type { Task } from '../server/types.js'

const uri = process.env.NEXO_MCP_TEST_URL
// A CLI roda fora do repositório: o carregador de TypeScript vai por caminho absoluto.
const tsx = pathToFileURL(createRequire(resolve('package.json')).resolve('tsx')).href

test(
  'CLI nexo consulta, anota e libera pela conversa do agente, sem assumir tarefa',
  {
    skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.',
    timeout: 60000,
  },
  async (t) => {
    const url = new URL(uri!)
    const host = url.searchParams.get('host') ?? url.hostname
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'))
    const namespace = 'nexo_cli_' + randomUUID().replaceAll('-', '')
    const admin = new Postgres({ connectionString: url.href })
    await admin.connect()
    await admin.query('CREATE SCHEMA ' + namespace)
    url.searchParams.set('options', '-c search_path=' + namespace)
    const home = await mkdtemp(join(tmpdir(), 'nexo-test-cli-'))
    const env = { NEXO_HOME: home, NEXO_DATABASE_URL: url.href, NEXO_SSH_HOST: '', NEXO_MCP_PORT: '0' }
    const before = Object.keys(env).map((key) => [key, process.env[key]] as const)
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
    const { database } = await import('../server/connection.js')
    const { localMcp } = await import('../server/local-mcp.js')
    const db = await database()
    const endpoint = await localMcp(db)
    // A conexão do agente fica aberta durante o teste, como numa conversa em andamento.
    const agentClient = new Client({ name: 'claude-code', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), {
      requestInit: { headers: { authorization: 'Bearer ' + endpoint.token } },
    })
    try {
      const { store } = db
      const project = await store.createProject({ key: 'CLI', name: 'Linha de comando' })
      const created = await store.createTask({
        projectId: project.id,
        title: 'Publicar o instalador',
        steps: [
          { title: 'Assinar', done: true },
          { title: 'Notarizar', done: false },
        ],
      })
      const sessions = () => store.listSessions({ projectId: project.id, taskId: created.id })

      // O processo real da CLI, pelo mesmo ponto de entrada do servidor stdio.
      function nexo(args: string[], more: Record<string, string> = {}, input?: string) {
        return new Promise<{ code: number | null; out: string; err: string }>((done, fail) => {
          const child = spawn(process.execPath, ['--import', tsx, resolve('server/mcp.ts'), ...args], {
            // Fora de um repositório git: o projeto vem de --project ou por ser o único.
            cwd: home,
            env: {
              PATH: process.env.PATH,
              NODE_PATH: resolve('node_modules'),
              NEXO_HOME: home,
              NEXO_MCP_URL: endpoint.url,
              NEXO_MCP_TOKEN: endpoint.token,
              ...more,
            },
          })
          let out = '',
            err = ''
          child.stdout.on('data', (d) => (out += d))
          child.stderr.on('data', (d) => (err += d))
          child.on('error', fail)
          child.on('close', (code) => done({ code, out: out.trim(), err: err.trim() }))
          child.stdin.end(input)
        })
      }
      const ana = ['--agent', 'Ana']

      const help = await nexo(['help'])
      assert.equal(help.code, 0)
      assert.match(help.out, /nexo brief/)
      const anonymous = await nexo(['brief'])
      assert.equal(anonymous.code, 1)
      assert.match(anonymous.err, /--agent/)
      const offline = await nexo(['brief', ...ana], { NEXO_MCP_URL: 'http://127.0.0.1:1/mcp' })
      assert.equal(offline.code, 2)
      assert.match(offline.err, /Abra o app/)
      const wrongKey = await nexo(['brief', ...ana], { NEXO_MCP_TOKEN: 'a'.repeat(64) })
      assert.equal(wrongKey.code, 2)
      const missing = await nexo(['brief', ...ana, '--project', 'NADA'])
      assert.equal(missing.code, 1)
      assert.match(missing.err, /Projetos: CLI/)

      const next = await nexo(['brief', ...ana, '--json'])
      assert.equal(next.code, 0, next.err)
      const brief = JSON.parse(next.out) as Brief
      assert.equal(brief.task?.id, created.id)
      assert.equal(brief.nextAction, 'claim_next')
      const text = await nexo(['brief', '--project', 'cli'], { NEXO_AGENT: 'Ana' })
      assert.equal(
        text.out,
        [
          'CLI-1 · A fazer · sem responsável',
          'Publicar o instalador',
          'Etapas 1/2 · próxima: Notarizar',
          'Ação sugerida: claim_next',
        ].join('\n'),
      )
      assert.equal((await nexo(['brief', ...ana, '--short'])).out, 'CLI-1 · 1/2 · Publicar o instalador')
      // Consultar não reserva nem cria sessão; anotar e liberar exigem tarefa em andamento.
      assert.equal((await sessions()).length, 0)
      const idle = await nexo(['note', ...ana, 'Sem tarefa'])
      assert.equal(idle.code, 1)
      assert.match(idle.err, /Sem tarefa em andamento/)

      await agentClient.connect(transport)
      const claimed = CallToolResultSchema.parse(
        await agentClient.callTool({
          name: 'claim_next',
          arguments: { projectId: project.id, agent: 'Ana', clientSessionId: 'conversa-1' },
        }),
      )
      assert.ok(!claimed.isError)
      const [live] = await sessions()
      assert.ok(live.active)

      // Mesma conversa: a nota entra na execução viva, sem abrir outra sessão.
      const same = { CLAUDE_CODE_SESSION_ID: 'conversa-1' }
      const noted = await nexo(['note', ...ana, 'Assinatura', 'conferida'], same)
      assert.equal(noted.code, 0, noted.err)
      assert.equal(noted.out, 'Nota registrada em CLI-1.')
      const piped = await nexo(
        ['note', ...ana, '--task', 'CLI-1', '--analysis', '-'],
        same,
        'Linha 1\nLinha 2\n',
      )
      assert.equal(piped.code, 0, piped.err)
      const detail = await store.getTask({ taskId: created.id })
      assert.deepEqual(
        detail.notes.map((n) => [n.author, n.kind, n.body]),
        [
          ['Ana', 'comment', 'Assinatura conferida'],
          ['Ana', 'analysis', 'Linha 1\nLinha 2'],
        ],
      )
      assert.deepEqual(
        (await sessions()).map((s) => [s.id, s.active]),
        [[live.id, true]],
      )
      assert.equal((await nexo(['note', ...ana, '--task', 'CLI-9', 'x'], same)).code, 1)

      // Outra conversa não libera a sessão alheia.
      const stranger = await nexo(['release', ...ana], { CLAUDE_CODE_SESSION_ID: 'conversa-2' })
      assert.equal(stranger.code, 1)
      assert.match(stranger.err, /não está em execução/)
      const unknown = await nexo(['release', ...ana])
      assert.equal(unknown.code, 1)
      assert.ok((await sessions()).find((s) => s.id === live.id)?.active)

      const released = await nexo(['release', ...ana, '--json'], same)
      assert.equal(released.code, 0, released.err)
      assert.deepEqual(JSON.parse(released.out), { released: true, task: 'CLI-1' })
      assert.ok((await sessions()).every((s) => !s.active))
      // Liberar não muda responsável nem etapa, e não deixa a CLI assumir a tarefa.
      const after = (await store.getTask({ taskId: created.id })).task as Task
      assert.equal(after.status, 'doing')
      assert.equal(after.assignee, 'Ana')
      assert.equal((await nexo(['release', ...ana], same)).code, 1)
    } finally {
      await agentClient.close().catch(() => {})
      await endpoint.close()
      await db.close()
    }
  },
)
