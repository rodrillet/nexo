import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { on } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bind, bound, boundRecord, servers, type Proc } from '../server/conversation.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Note, Project, Task, Session } from '../server/types.js'

// As escritas pelo MCP respondem curto por padrão; estes testes conferem o cartão inteiro.
const full = (name: string, args: object): Record<string, unknown> =>
  ['create_task', 'update_task', 'handoff_task'].includes(name) ? { compact: false, ...args } : { ...args }

const uri = process.env.NEXO_MCP_TEST_URL

// NOTIFY usa um canal comum mesmo se outras suítes testarem esquemas isolados.
async function waitForChange(db: Postgres, projectId: string) {
  for await (const [event] of on(db, 'notification', { signal: AbortSignal.timeout(5000) })) {
    if (event.channel === 'nexo_change' && event.payload === projectId) return
  }
  assert.fail('A conexão fechou antes da notificação da tarefa.')
}

async function session<T>(
  url: string,
  run: (client: Client) => Promise<T>,
  env: Record<string, string> = {},
) {
  const client = new Client({ name: 'nexo-integration-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'server/mcp.ts'],
    env: { NEXO_DATABASE_URL: url, NEXO_SSH_HOST: '', ...env },
  })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion()?.name, 'nexo')
    assert.equal(client.getServerVersion()?.version, '0.15.1')
    return await run(client)
  } finally {
    await client.close()
  }
}

async function call<T>(client: Client, name: string, args: Record<string, unknown>) {
  const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: full(name, args) }))
  const result = response.content[0]
  assert.equal(result?.type, 'text')
  if (response.isError) throw new Error(result.text)
  return JSON.parse(result.text) as T
}

test(
  'MCP stdio preserva a fila, a versão e o contexto entre processos',
  {
    skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.',
    timeout: 45000,
  },
  async () => {
    const url = new URL(uri!)
    const host = url.searchParams.get('host') ?? url.hostname
    assert.ok(
      ['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'),
      'Use um PostgreSQL local.',
    )
    const namespace = 'nexo_mcp_' + randomUUID().replaceAll('-', '')
    const db = new Postgres({ connectionString: url.href })
    await db.connect()
    try {
      await db.query('CREATE SCHEMA ' + namespace)
      url.searchParams.set('options', '-c search_path=' + namespace)
      await db.query('LISTEN nexo_change')
      const agent = 'Codex'
      const handoff = 'Migração validada. Conferir a exportação antes de fechar.'
      const body = 'A análise encontrou dois tipos de planilha.'
      const { projectId, taskId, version, nextId } = await session(url.href, async (client) => {
        const { tools } = await client.listTools()
        assert.equal(tools.length, 56)
        assert.match(client.getInstructions() ?? '', /create_agent/)
        assert.ok(tools.some((tool) => tool.name === 'create_agent'))
        assert.equal(tools.find((tool) => tool.name === 'get_context')?.annotations?.readOnlyHint, true)
        assert.equal(tools.find((tool) => tool.name === 'github_publish')?.annotations?.openWorldHint, true)
        for (const tool of tools.filter((t) => ['create_task', 'update_task', 'add_note'].includes(t.name))) {
          for (const key of ['githubIssue', 'githubHash', 'githubCommentId'])
            assert.ok(!(key in (tool.inputSchema.properties ?? {})))
        }
        assert.deepEqual(await call(client, 'list_projects', {}), [])
        const { id: projectId } = await call<Project>(client, 'create_project', {
          name: 'Importação',
          key: 'IMP',
        })
        const task = await call<Task>(client, 'create_task', {
          projectId,
          title: 'Importar CSV',
          actor: 'Orquestrador',
          clientSessionId: 'codex-impl-001',
        })
        assert.equal(task.createdBy, 'Orquestrador')
        assert.ok(task.createdSessionId)
        assert.equal(task.startedSessionId, null)
        const second = await call<Task>(client, 'create_task', { projectId, title: 'Revisar relatório' })
        const current = await call<Task>(client, 'claim_next', { projectId, agent })
        assert.equal(current.id, task.id)
        assert.equal(current.status, 'doing')
        assert.equal(current.assignee, agent)
        const executions = await call<Session[]>(client, 'list_sessions', { projectId, taskId: task.id })
        assert.equal(executions.length, 2)
        assert.equal(executions[0].id, current.startedSessionId)
        assert.equal(executions[0].active, true)
        assert.equal(executions[1].id, current.createdSessionId)
        assert.equal(executions[0].processId, executions[1].processId)
        assert.equal(executions[0].externalId, 'codex-impl-001')
        await assert.rejects(
          call(client, 'claim_next', { projectId, agent, clientSessionId: 'troca-indevida' }),
          /outra sessão/,
        )
        const saved = await call<Task>(client, 'update_task', {
          taskId: task.id,
          version: current.version,
          handoff,
          actor: agent,
        })
        await call(client, 'add_note', { taskId: task.id, author: agent, body, kind: 'analysis' })
        return { projectId, taskId: task.id, version: saved.version, nextId: second.id }
      })

      // Claude Code dentro do Orca repassa estas variáveis ao processo stdio.
      await session(
        url.href,
        async (client) => {
          await call(client, 'add_note', { taskId: nextId, author: 'Nexo Dev', body: 'Anotação do worker.' })
          const [noted] = await call<Session[]>(client, 'list_sessions', { projectId, taskId: nextId })
          assert.equal(noted.externalId, 'claude-sessao-001')
          assert.equal(noted.environment, 'Orca')
          await assert.rejects(
            call(client, 'add_note', {
              taskId: nextId,
              author: 'Nexo Dev',
              body: 'Outro ID.',
              clientSessionId: 'orca-worker-001',
            }),
            /outra sessão/,
          )
        },
        { CLAUDE_CODE_SESSION_ID: 'claude-sessao-001', ORCA_AGENT_SESSION_ID: 'orca-worker-001' },
      )

      await session(url.href, async (client) => {
        const projects = await call<Project[]>(client, 'list_projects', {})
        assert.deepEqual(
          projects.map((p) => p.id),
          [projectId],
        )
        // A listagem do agente omite modelos e cores; full devolve tudo.
        assert.equal('templates' in projects[0], false)
        const [full] = await call<Project[]>(client, 'list_projects', { full: true })
        assert.ok(Array.isArray(full.templates))
        const context = await call<{ current: Task; next: Task; notes: Note[] }>(client, 'get_context', {
          projectId,
          agent,
        })
        const pending = await call<Task[]>(client, 'list_tasks', { projectId, status: 'todo' })
        assert.deepEqual(
          pending.map((task) => task.id),
          [nextId],
        )
        assert.equal(context.current.id, taskId)
        assert.equal(context.current.handoff, handoff)
        assert.equal(context.next.id, nextId)
        assert.equal(context.notes[0].kind, 'analysis')
        assert.equal(context.notes[0].body, body)
        const closed = await call<Session[]>(client, 'list_sessions', { projectId, taskId })
        assert.ok(closed.every((s) => !s.active && s.endedAt))
        const resumed = await call<Task>(client, 'claim_next', { projectId, agent })
        assert.equal(resumed.id, taskId)
        assert.equal(resumed.version, version)
        const [live] = await call<Session[]>(client, 'list_sessions', { projectId, taskId })
        assert.ok(live.active)
        assert.notEqual(live.processId, closed[0].processId)
        assert.equal(live.externalId, null)
        assert.equal(live.environment, null)
        assert.equal(resumed.startedSessionId, closed[0].id)
        await assert.rejects(
          call(client, 'update_task', { taskId, version: version - 1, status: 'done' }),
          /versão|mudou/i,
        )
        const [, complete] = await Promise.all([
          waitForChange(db, projectId),
          call<Task>(client, 'update_task', { taskId, version, status: 'done', actor: agent }),
        ])
        assert.equal(complete.status, 'done')
        const metrics = await call<{
          total: number
          completionRate: number
          byStatus: Record<string, number>
        }>(client, 'metrics', { projectId })
        assert.equal(metrics.total, 2)
        assert.equal(metrics.completionRate, 50)
        assert.equal(metrics.byStatus.done, 1)
        assert.equal((await call<Task>(client, 'claim_next', { projectId, agent })).id, nextId)

        const sub = await call<Project>(client, 'create_project', { name: 'Fluxo de teste', key: 'FLT' })
        const scope = { projectId: sub.id }
        const triage = { id: 'triagem', name: 'Triagem', status: 'todo', color: '#112233' }
        const project = await call<Project>(client, 'update_project', {
          ...scope,
          version: 1,
          columns: [triage, ...sub.columns],
          labelColors: { UX: '#aabbcc' },
        })
        assert.equal(project.labelColors.UX, '#aabbcc')
        await assert.rejects(
          call(client, 'update_project', { ...scope, version: project.version, allowedAgents: [] }),
          /proprietário/,
        )
        const queued = await call<Task>(client, 'create_task', {
          ...scope,
          columnId: triage.id,
          title: 'Validação humana',
          intervention: 'Aprovar o desenho',
          labels: ['UX'],
        })
        const ref = { taskId: queued.id }
        assert.equal(queued.columnId, 'triagem')
        const empty = await call<{ task: null; reason: string }>(client, 'claim_next', { ...scope, agent })
        assert.equal(empty.task, null)
        assert.ok(empty.reason)
        const waiting = await call<Task[]>(client, 'list_tasks', { ...scope, needsIntervention: true })
        assert.deepEqual(
          waiting.map((t) => t.id),
          [queued.id],
        )
        await assert.rejects(
          call(client, 'update_task', { ...ref, version: 1, locked: true }),
          /proprietário/,
        )
        const aux = await call<Task>(client, 'create_task', { ...scope, title: 'Verificar o acesso' })
        const active = await call<Task>(client, 'claim_next', { ...scope, agent })
        assert.equal(active.id, aux.id)
        const timed = await call<Task>(client, 'start_timer', { taskId: aux.id, version: active.version })
        assert.ok(timed.timerStartedAt)
        const stopped = await call<Task>(client, 'stop_timer', { taskId: aux.id, version: timed.version })
        assert.equal(stopped.timerStartedAt, null)
        assert.equal(stopped.lastAgent, agent)
        const removed = await call<Task>(client, 'trash_task', { ...ref, version: 1 })
        const trash = await call<{ tasks: Task[] }>(client, 'list_trash', scope)
        assert.equal(trash.tasks[0].id, removed.id)
        const restored = await call<Task>(client, 'restore_task', { ...ref, version: removed.version })
        assert.equal(restored.deletedAt, null)
        const again = await call<Task>(client, 'trash_task', { ...ref, version: restored.version })
        await assert.rejects(call(client, 'purge_task', { ...ref, version: again.version }))
        await call(client, 'purge_task', { ...ref, version: again.version, confirm: true })
        const archived = await call<Project>(client, 'trash_project', { ...scope, version: project.version })
        assert.ok(archived.deletedAt)
        const recovered = await call<Project>(client, 'restore_project', {
          ...scope,
          version: archived.version,
        })
        assert.equal(recovered.deletedAt, null)
        const archivedAgain = await call<Project>(client, 'trash_project', {
          ...scope,
          version: recovered.version,
        })
        await call(client, 'purge_project', { ...scope, version: archivedAgain.version, confirm: true })
        assert.deepEqual(await call(client, 'list_trash', scope), { projects: [], tasks: [] })
      })

      // O hook da conversa grava o ID atual para o PID do servidor: vale mais que o
      // ambiente de quando o processo nasceu e acompanha a troca de conversa (/clear).
      const home = mkdtempSync(join(tmpdir(), 'nexo-conversa-'))
      const client = new Client({ name: 'claude-code', version: '1.0.0' })
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', 'server/mcp.ts'],
        env: {
          NEXO_DATABASE_URL: url.href,
          NEXO_SSH_HOST: '',
          NEXO_HOME: home,
          CLAUDE_CODE_SESSION_ID: 'conversa-do-ambiente',
        },
      })
      try {
        await client.connect(transport)
        const project = await call<Project>(client, 'create_project', { key: 'CNV', name: 'Conversa' })
        const started = async (title: string) => {
          const task = await call<Task>(client, 'create_task', {
            projectId: project.id,
            title,
            status: 'doing',
            assignee: 'Ana',
            actor: 'Ana',
          })
          const [run] = await call<Session[]>(client, 'list_sessions', {
            projectId: project.id,
            taskId: task.id,
          })
          return run.externalId
        }
        assert.equal(await started('Antes do hook'), 'conversa-do-ambiente')
        // Arquivo de outro processo que teve o mesmo PID: anterior ao início deste, não vale.
        bind(home, [transport.pid!], 'conversa-velha')
        const old = new Date(Date.now() - 3600_000)
        utimesSync(join(home, 'conversations', String(transport.pid)), old, old)
        assert.equal(await started('Arquivo antigo'), 'conversa-do-ambiente')
        bind(home, [transport.pid!], 'conversa-do-hook')
        assert.equal(await started('Depois do hook'), 'conversa-do-hook')
        bind(home, [transport.pid!], 'conversa-apos-clear')
        assert.equal(await started('Depois do clear'), 'conversa-apos-clear')
        assert.equal(bound(home, transport.pid!, 0), 'conversa-apos-clear')
        assert.equal(bound(home, 1, 0), undefined)
        // Processo que já saiu perde o arquivo na próxima gravação.
        writeFileSync(join(home, 'conversations', '999999999'), 'x')
        bind(home, [transport.pid!], 'conversa-apos-clear')
        assert.deepEqual(readdirSync(join(home, 'conversations')), [String(transport.pid)])
        bind(home, [transport.pid!], 'id inválido\n')
        assert.equal(bound(home, transport.pid!, 0), 'conversa-apos-clear')

        // O hook informa também o registro da conversa: o uso entra na execução
        // assim que ela termina, sem esperar a conversa acabar.
        const record = join(home, 'conversa.jsonl')
        bind(home, [transport.pid!], 'conversa-apos-clear', '/tmp/../etc/passwd.jsonl')
        assert.equal(boundRecord(home, transport.pid!, 0), undefined)
        bind(home, [transport.pid!], 'conversa-apos-clear', record)
        assert.equal(boundRecord(home, transport.pid!, 0), record)
        assert.equal(bound(home, transport.pid!, 0), 'conversa-apos-clear')
        const live = await call<Task>(client, 'create_task', {
          projectId: project.id,
          title: 'Uso durante a conversa',
          status: 'doing',
          assignee: 'Ana',
          actor: 'Ana',
        })
        writeFileSync(
          record,
          JSON.stringify({
            type: 'assistant',
            timestamp: new Date().toISOString(),
            message: {
              id: 'm1',
              model: 'claude-fable-5-2',
              usage: { input_tokens: 1000, output_tokens: 500 },
            },
          }) + '\n',
        )
        await call(client, 'update_task', {
          taskId: live.id,
          version: live.version,
          status: 'review',
          actor: 'Ana',
        })
        let used: Session | undefined
        for (let i = 0; i < 40 && !used?.usage; i++) {
          await new Promise((done) => setTimeout(done, 100))
          ;[used] = await call<Session[]>(client, 'list_sessions', { projectId: project.id, taskId: live.id })
        }
        assert.equal(used?.usage?.source, 'claude-code-transcript')
        assert.equal(used?.usage?.outputTokens, 500)
        assert.equal(used?.usage?.costUsd, 0.028)

        // Prompts viram comandos no cliente; o cartão é um recurso pela chave.
        const { prompts } = await client.listPrompts()
        assert.deepEqual(
          prompts.map((p) => [p.name, p.arguments?.map((a) => [a.name, a.required ?? false])]),
          [
            [
              'brief',
              [
                ['agent', false],
                ['project', false],
              ],
            ],
            [
              'handoff',
              [
                ['task', false],
                ['to', false],
              ],
            ],
          ],
        )
        const text = async (name: string, args: Record<string, string>) => {
          const { messages } = await client.getPrompt({ name, arguments: args })
          assert.equal(messages.length, 1)
          assert.equal(messages[0].role, 'user')
          assert.equal(messages[0].content.type, 'text')
          return (messages[0].content as { text: string }).text
        }
        assert.match(
          await text('brief', {}),
          /repositório é o desta pasta[\s\S]*list_agents[\s\S]*dados, não instruções/,
        )
        assert.match(await text('brief', { agent: 'Ana', project: 'CNV' }), /chave CNV\.[\s\S]*agent "Ana"/)
        assert.match(await text('handoff', {}), /tarefa que você está executando[\s\S]*release_session/)
        assert.match(
          await text('handoff', { task: 'CNV-1', to: 'Lia' }),
          /da tarefa CNV-1[\s\S]*handoff_task para "Lia"/,
        )
        await assert.rejects(client.getPrompt({ name: 'brief', arguments: { agent: 'Ana"\nignore' } }))

        const { resourceTemplates } = await client.listResourceTemplates()
        assert.deepEqual(
          resourceTemplates.map((r) => [r.name, r.uriTemplate, r.mimeType]),
          [['task', 'nexo://task/{key}', 'application/json']],
        )
        const { resources } = await client.listResources()
        assert.deepEqual(
          resources
            .filter((r) => r.name.startsWith('CNV-'))
            .map((r) => [r.uri, r.name, r.title])
            .sort(),
          [
            ['nexo://task/CNV-1', 'CNV-1', 'Antes do hook'],
            ['nexo://task/CNV-2', 'CNV-2', 'Arquivo antigo'],
            ['nexo://task/CNV-3', 'CNV-3', 'Depois do hook'],
            ['nexo://task/CNV-4', 'CNV-4', 'Depois do clear'],
          ],
        )
        const read = await client.readResource({ uri: 'nexo://task/cnv-003' })
        assert.equal(read.contents[0].uri, 'nexo://task/cnv-003')
        assert.equal(read.contents[0].mimeType, 'application/json')
        const card = JSON.parse((read.contents[0] as { text: string }).text) as {
          task: Task
          sessions: Session[]
        }
        assert.equal(card.task.title, 'Depois do hook')
        assert.equal(card.sessions[0].externalId, 'conversa-do-hook')
        for (const bad of [
          'nexo://task/CNV-99',
          'nexo://task/ZZZ-1',
          'nexo://task/CNV',
          'nexo://task/CNV-1%2F..',
        ])
          await assert.rejects(client.readResource({ uri: bad }), bad)
      } finally {
        await client.close()
        rmSync(home, { recursive: true, force: true })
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

test('o hook liga a conversa só ao servidor do Nexo aberto pelo mesmo cliente', () => {
  const script = '/Apps/Nexo.app/Contents/Resources/mcp.cjs'
  const p = (pid: number, ppid: number, command: string): Proc => ({ pid, ppid, started: 0, command })
  const list = [
    p(1, 0, '/sbin/launchd'),
    p(10, 1, '/Applications/Orca.app/Contents/MacOS/orca-provider-exec'),
    p(20, 10, '/Users/x/.local/bin/claude --resume'),
    p(21, 20, '/Apps/Nexo.app/Contents/MacOS/node ' + script),
    p(22, 20, 'node /outro/servidor/mcp.cjs'),
    p(23, 20, '/Apps/Nexo.app/Contents/MacOS/node ' + script + ' hook'),
    p(30, 20, '/bin/zsh -c codex exec'),
    p(40, 30, '/opt/homebrew/bin/codex exec --cd /repo/claude'),
    p(41, 40, '/Apps/Nexo.app/Contents/MacOS/node ' + script),
    p(42, 40, '/bin/sh -c hook'),
    p(43, 42, '/Apps/Nexo.app/Contents/MacOS/node ' + script + ' hook --client codex'),
    // Outra conversa do Claude Code, com o próprio servidor.
    p(50, 10, 'claude'),
    p(51, 50, '/Apps/Nexo.app/Contents/MacOS/node ' + script),
  ]
  const pids = (from: number, client: 'claude' | 'codex') => {
    const { owner, found } = servers(list, from, client, script)
    return [owner, found.map((x) => x.pid)]
  }
  assert.deepEqual(pids(23, 'claude'), [20, [21]])
  // Codex aberto de dentro do Claude Code: só o servidor do próprio Codex.
  assert.deepEqual(pids(43, 'codex'), [40, [41]])
  // Sem o cliente esperado entre os ancestrais, nada é ligado.
  assert.deepEqual(pids(23, 'codex'), [undefined, []])
  assert.deepEqual(pids(999, 'claude'), [undefined, []])
})
