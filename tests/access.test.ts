import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client as Postgres } from 'pg'
import type { Access } from '../server/access.js'
import type { Project, Task, Note } from '../server/types.js'

const uri = process.env.NEXO_MCP_TEST_URL

test(
  'Convites por projeto isolam leitores, editores e agentes no HTTP real',
  {
    skip: !uri && 'Defina NEXO_MCP_TEST_URL para um PostgreSQL local de testes.',
    timeout: 45000,
  },
  async (t) => {
    const databaseUrl = new URL(uri!)
    const host = databaseUrl.searchParams.get('host') ?? databaseUrl.hostname
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'))
    const namespace = 'nexo_access_' + randomUUID().replaceAll('-', '')
    const admin = new Postgres({ connectionString: databaseUrl.href })
    await admin.connect()
    await admin.query('CREATE SCHEMA ' + namespace)
    databaseUrl.searchParams.set('options', '-c search_path=' + namespace)
    const home = await mkdtemp(join(tmpdir(), 'nexo-access-'))
    const env = {
      NEXO_HOME: home,
      NEXO_DATABASE_URL: databaseUrl.href,
      NEXO_SSH_HOST: '',
      NEXO_DISABLE_GITHUB: '1',
      NEXO_MCP_PORT: '0',
    }
    const before = Object.keys(env).map((k) => [k, process.env[k]] as const)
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
    const { authenticateMcp, gateFor, manageAccess, migrateAccess } = await import('../server/access.js')
    const { localMcp } = await import('../server/local-mcp.js')
    const db = await database()
    try {
      await migrateAccess(db.pool)
      const endpoint = await localMcp(db)
      try {
        const { store } = db
        const p = await store.createProject({ key: 'UM', name: 'Produto' })
        const q = await store.createProject({ key: 'DOIS', name: 'Pesquisa' })
        const a = await store.createTask({ projectId: p.id, title: 'Tarefa do primeiro projeto' })
        const b = await store.createTask({ projectId: q.id, title: 'Tarefa do segundo projeto' })
        await store.addNote({ taskId: a.id, author: 'Direção', kind: 'analysis', body: 'Análise interna' })
        await store.addNote({ taskId: a.id, author: 'Direção', body: 'Comentário público' })
        await store.createAgent({ projectId: p.id, name: 'Alba', provider: 'Claude' })
        await store.createAgent({ projectId: p.id, name: 'Luz', provider: 'Codex' })
        const reserved = await store.createTask({ projectId: p.id, title: 'Reservada', assignee: 'Luz' })
        await store.updateProject({
          projectId: p.id,
          version: p.version,
          allowedAgents: ['Alba'],
          allowedProviders: ['Claude'],
        })

        async function invite(projectId: string, name: string, role: Access['role']) {
          const r = await manageAccess(db, 'invite', { projectId, name, role, days: 7 })
          assert.ok('token' in r && r.token)
          const member = await authenticateMcp(db, r.token)
          assert.ok(member)
          return { key: r.token, member }
        }
        const viewer = await invite(p.id, 'Leitura', 'viewer')
        const editor = await invite(p.id, 'Bia', 'editor')
        const guest2 = await invite(q.id, 'Bia', 'editor')
        const agent = await invite(p.id, 'Alba', 'agent')
        const guest = (key: string, op: string, body: object = {}, more: Record<string, string> = {}) =>
          fetch(new URL('/guest/' + op, endpoint.url), {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json', ...more },
            body: JSON.stringify(body),
          })
        const rejected = async (r: Promise<Response>) =>
          assert.ok([400, 401, 403, 404, 409].includes((await r).status))
        function mcp(key: string, sessionId?: string) {
          const headers: Record<string, string> = {
            Authorization: 'Bearer ' + key,
            Accept: 'application/json, text/event-stream',
          }
          if (sessionId) headers['mcp-session-id'] = sessionId
          return fetch(endpoint.url, { method: 'GET', headers, signal: AbortSignal.timeout(3000) })
        }

        await t.test(
          'Entrada recusa chaves inválidas, papéis errados, origens externas e agentes fora da política',
          async () => {
            const redirect = await fetch(new URL('/guest', endpoint.url), { redirect: 'manual' })
            assert.equal(redirect.status, 302)
            assert.equal(redirect.headers.get('location'), '/guest/')
            assert.equal((await guest('sem-chave', 'login')).status, 401)
            assert.equal((await guest(agent.key, 'login')).status, 401)
            assert.equal(
              (await guest(editor.key, 'login', {}, { origin: 'https://example.org' })).status,
              403,
            )
            assert.equal((await mcp(editor.key)).status, 401)
            await assert.rejects(invite(p.id, 'Luz', 'agent'), /negado/)
            await assert.rejects(invite(q.id, 'Alba', 'agent'), /negado/)
            await assert.rejects(
              manageAccess(db, 'invite', { projectId: q.id, name: 'Teste', role: 'owner', days: 1 }),
            )
            await assert.rejects(
              manageAccess(db, 'revoke', { projectId: q.id, id: editor.member.id }),
              /negado/,
            )
          },
        )

        await t.test('Leitura isola tarefas e análises, sem conceder alterações', async () => {
          const login = await guest(viewer.key, 'login', { projectId: q.id, role: 'editor' })
          assert.equal(login.status, 200)
          const data = (await login.json()) as {
            member: Access
            project: Project
            tasks: Task[]
            notes: Note[]
          }
          assert.equal(data.member.role, 'viewer')
          assert.equal(data.project.id, p.id)
          assert.deepEqual(Object.keys(data.member).sort(), ['name', 'role'])
          assert.ok(!Object.hasOwn(data.project, 'allowedAgents'))
          assert.ok(!Object.hasOwn(data.project, 'allowedProviders'))
          for (const card of data.tasks) {
            for (const key of ['githubHash', 'createdSessionId', 'startedSessionId'])
              assert.ok(!Object.hasOwn(card, key))
          }
          assert.deepEqual(
            data.tasks.map((task) => task.id),
            [a.id, reserved.id],
          )
          assert.deepEqual(
            data.notes.map((note) => note.kind),
            ['comment'],
          )
          assert.ok(!JSON.stringify(data).includes(viewer.key))
          await rejected(
            guest(viewer.key, 'update_task', { taskId: a.id, version: a.version, title: 'Alterada' }),
          )
          await rejected(guest(viewer.key, 'create_task', { projectId: p.id, title: 'Nova' }))
          await rejected(guest(viewer.key, 'add_note', { taskId: a.id, body: 'Espúria' }))
          assert.equal((await store.getTask({ taskId: a.id })).task.title, a.title)
        })

        await t.test(
          'Edição preserva autoria e impede mutações cruzadas, administrativas e obsoletas',
          async () => {
            const login = await guest(editor.key, 'login')
            assert.equal(login.status, 200)
            const foreign = await guest(guest2.key, 'board')
            assert.equal((await foreign.json()).project.id, q.id)
            await rejected(
              guest(editor.key, 'update_task', { taskId: b.id, version: b.version, title: 'Indevida' }),
            )
            await rejected(guest(editor.key, 'create_task', { projectId: q.id, title: 'Indevida' }))
            await rejected(guest(editor.key, 'invite', { projectId: p.id, name: 'Escalada', role: 'editor' }))
            await rejected(
              guest(editor.key, 'update_task', { taskId: a.id, version: a.version, locked: true }),
            )
            await rejected(guest(editor.key, 'trash_task', { taskId: a.id, version: a.version }))
            await rejected(guest(editor.key, 'start_timer', { taskId: a.id, version: a.version }))
            for (const changes of [{ assignee: 'Alba' }, { intervention: null }, { handoff: 'Inválido' }]) {
              await rejected(
                guest(editor.key, 'update_task', { taskId: a.id, version: a.version, ...changes }),
              )
            }
            assert.equal(
              (await guest(editor.key, 'create_task', { projectId: p.id, title: 'Cartão do portal' })).status,
              200,
            )
            const note = await guest(editor.key, 'add_note', {
              taskId: a.id,
              author: 'Outro',
              kind: 'analysis',
              body: 'Visível',
            })
            assert.equal(note.status, 200)
            const current = await store.getTask({ taskId: a.id })
            assert.equal(current.notes.at(-1)?.author, 'Bia')
            assert.equal(current.notes.at(-1)?.kind, 'comment')
            const changed = await guest(editor.key, 'update_task', {
              taskId: a.id,
              version: a.version,
              actor: 'Outro',
              title: 'Revisada',
            })
            assert.equal(changed.status, 200)
            const updated = await store.getTask({ taskId: a.id })
            assert.equal(updated.activity[0].actor, 'Bia')
            assert.equal(updated.task.title, 'Revisada')
            await rejected(
              guest(editor.key, 'update_task', { taskId: a.id, version: a.version, title: 'Obsoleta' }),
            )
            assert.equal((await store.getTask({ taskId: b.id })).task.title, b.title)
          },
        )

        await t.test('MCP usa a identidade do convite e revalida uma sessão revogada', async () => {
          const client = new Client({ name: 'Cliente de integração', version: '1.0' })
          const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), {
            requestInit: { headers: { Authorization: 'Bearer ' + agent.key } },
          })
          const invoke = async <T>(name: string, args: object) => {
            const r = CallToolResultSchema.parse(await client.callTool({ name, arguments: { ...args } }))
            const first = r.content[0]
            assert.equal(first.type, 'text')
            if (r.isError) throw Error(first.text)
            return JSON.parse(first.text) as T
          }
          try {
            await client.connect(transport)
            assert.ok(transport.sessionId)
            const { tools } = await client.listTools()
            assert.deepEqual(tools.map((tool) => tool.name).sort(), [
              'accept_handoff',
              'add_note',
              'claim_next',
              'create_task',
              'get_brief',
              'get_context',
              'get_task',
              'github_events',
              'handoff_task',
              'list_agents',
              'list_projects',
              'list_sessions',
              'list_tasks',
              'metrics',
              'release_session',
              'start_timer',
              'stop_timer',
              'update_task',
            ])
            assert.match(client.getInstructions() ?? '', /convite/)
            assert.doesNotMatch(client.getInstructions() ?? '', /create_agent/)
            assert.deepEqual(
              (await invoke<Project[]>('list_projects', {})).map((item) => item.id),
              [p.id],
            )
            await assert.rejects(invoke('list_tasks', { projectId: q.id }), /negado/)
            await assert.rejects(invoke('get_task', { taskId: b.id }), /negado/)
            const forbidden = { projectId: p.id, allowedAgents: [], version: 2 }
            await assert.rejects(invoke('update_project', forbidden), /Tool update_project not found/)
            await assert.rejects(
              gateFor(db, agent.member)('update_project', forbidden, async () =>
                assert.fail('Ação executada'),
              ),
              /negado/,
            )
            await assert.rejects(
              invoke('claim_next', { projectId: p.id, agent: 'Alba', replaceSessionId: randomUUID() }),
              /negado/,
            )
            await assert.rejects(
              invoke('create_task', { projectId: p.id, title: 'Incorreta', assignee: 'Luz' }),
              /negado/,
            )
            const foreign = { taskId: reserved.id, version: reserved.version, actor: 'Luz' }
            await assert.rejects(invoke('update_task', { ...foreign, assignee: null }), /outro agente/)
            await assert.rejects(invoke('update_task', { ...foreign, status: 'done' }), /outro agente/)
            await assert.rejects(invoke('start_timer', foreign), /outro agente/)
            assert.deepEqual((await store.getTask(foreign)).task, reserved)
            const owned = await invoke<Task>('claim_next', { projectId: p.id, agent: 'Luz' })
            assert.equal(owned.assignee, 'Alba')
            assert.equal(owned.lastAgent, 'Alba')
            assert.equal(owned.id, a.id)
            const note = await invoke<Note>('add_note', {
              taskId: a.id,
              author: 'Direção',
              body: 'Processada',
            })
            assert.equal(note.author, 'Alba')
            const held = await invoke<Task>('update_task', {
              taskId: owned.id,
              version: owned.version,
              intervention: 'Aguardar revisão',
            })
            await assert.rejects(
              invoke('update_task', { taskId: owned.id, version: held.version, intervention: null }),
              /intervenção/,
            )
            assert.equal((await store.getTask({ taskId: held.id })).task.intervention, held.intervention)
            await store.updateTask({ taskId: owned.id, version: held.version, intervention: null })
            assert.equal((await invoke<Task>('claim_next', { projectId: p.id, agent: 'Alba' })).id, owned.id)
            await manageAccess(db, 'revoke', { projectId: p.id, id: agent.member.id })
            assert.equal(await authenticateMcp(db, agent.key), null)
            assert.equal((await mcp(agent.key, transport.sessionId)).status, 401)
          } finally {
            await client.close()
          }
        })

        await t.test(
          'Revogação, expiração, falhas de versão e sucessos aparecem no estado correto de cada projeto',
          async () => {
            await manageAccess(db, 'revoke', { projectId: p.id, id: editor.member.id })
            assert.equal((await guest(editor.key, 'board')).status, 401)
            assert.equal((await guest(guest2.key, 'board')).status, 200)
            await db.pool.query(`UPDATE nexo_members SET "expiresAt"=now()-interval '1 second' WHERE id=$1`, [
              viewer.member.id,
            ])
            assert.equal((await guest(viewer.key, 'login')).status, 401)
            const details = await manageAccess(db, 'members', { projectId: p.id })
            assert.ok('members' in details && details.members && details.audit)
            assert.ok(details.members.every((member) => member.projectId === p.id && !('hash' in member)))
            assert.ok(!JSON.stringify(details).includes(editor.key))
            assert.ok(
              details.audit.every(
                (e) => e.projectId === p.id && e.memberId !== guest2.member.id && e.outcome !== 'pending',
              ),
            )
            const created = (await store.listTasks({ projectId: p.id })).find(
              (t) => t.title === 'Cartão do portal',
            )
            assert.ok(created)
            assert.ok(details.audit.some((e) => e.operation === 'create_task' && e.taskId === created.id))
            assert.ok(details.audit.some((e) => e.operation === 'claim_next' && e.taskId === a.id))
            for (const op of ['invite', 'login', 'add_note', 'claim_next', 'update_task', 'revoke']) {
              assert.ok(
                details.audit.some((e) => e.operation === op && e.outcome === 'ok'),
                op,
              )
            }
            assert.ok(
              details.audit.some(
                (e) =>
                  e.operation === 'update_task' && e.outcome === 'error' && e.memberId === editor.member.id,
              ),
            )
          },
        )
      } finally {
        await endpoint.close()
      }
    } finally {
      await db.close()
    }
  },
)
