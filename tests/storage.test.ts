import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL
test(
  'Espaço local do Nexo',
  { skip: !connectionString && 'Requer PostgreSQL de testes.', timeout: 60_000 },
  async (t) => {
    const url = new URL(connectionString!)
    const host = url.searchParams.get('host') ?? url.hostname
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'))
    const namespace = 'nexo_storage_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    url.searchParams.set('options', '-c search_path=' + namespace)
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nexo-storage-')))
    const env = {
      HOME: home,
      NEXO_HOME: join(home, 'local'),
      NEXO_DATABASE_URL: url.href,
      NEXO_SSH_HOST: '',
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
    // Never use the host's worktree area, trash, database, Git config or hooks.
    assert.equal(homedir(), home)
    const root = join(home, 'Exemplo local')
    await mkdir(root)
    const git = async (cwd: string, ...args: string[]) =>
      (
        await promisify(execFile)(
          '/usr/bin/git',
          [
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'user.name=Nexo',
            '-c',
            'user.email=test@example.invalid',
            ...args,
          ],
          { cwd, env: { HOME: home, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' } },
        )
      ).stdout
    await git(root, 'init', '-b', 'main')
    await writeFile(join(root, 'README.md'), 'ok')
    await writeFile(join(root, '.gitignore'), 'ignorado\n.next/\n')
    await mkdir(join(root, '.mypy_cache'))
    await writeFile(join(root, '.mypy_cache', 'arquivo'), 'preservar')
    await git(root, 'add', '.')
    await git(root, 'commit', '-m', 'Inicial')
    const cache = join(root, '.next', 'cache')
    await mkdir(cache, { recursive: true })
    await writeFile(join(cache, 'chunk'), 'dados')
    await symlink(join(root, '.next'), join(root, '.turbo'))
    const { storageActions, storageRequest } = await import('../server/storage.js')
    const { database } = await import('../server/connection.js')
    const { canUseTool } = await import('../server/access.js')
    const db = await database()
    try {
      const { store } = db
      const project = await store.createProject({ key: 'TMP', name: 'Temporário' })
      const projectId = project.id
      await store.createAgent({ projectId, name: 'Vega', provider: 'Codex' })
      const app = async (op: string, data: object = {}) =>
        storageRequest(store, 'storage_' + op, { projectId, ...data })
      const mcp = (op: keyof typeof storageActions, data: object = {}, client = 'Codex CLI') =>
        store.asClient({ processId: randomUUID(), client, externalId: null }, () =>
          storageActions[op].run(store, { projectId, ...data }),
        )
      await t.test('Só o app vincula a raiz. Protege repositório, caches versionados e links.', async () => {
        assert.equal((await app('inventory')).root, null)
        await assert.rejects(app('configure', { root: cache }), { status: 422 })
        await assert.rejects(app('configure', { root: '../repo' }), { status: 400 })
        await assert.rejects(app('configure', { root, cacheMinutes: -1 }))
        const report = await app('configure', { root, cacheMinutes: 10 })
        assert.equal(report.items.length, 3)
        assert.ok(report.items.find((i) => i.main)?.reason)
        assert.ok(report.items.find((i) => i.name === '.mypy_cache')?.reason)
        assert.equal(report.items.find((i) => i.path === cache)?.reason, null)
        assert.equal(
          report.items.some((i) => i.name === '.turbo/cache'),
          false,
        )
        for (const i of report.items.filter((i) => i.reason))
          await assert.rejects(app('preview', { id: i.id }), { status: 409 })
        assert.equal((await app('inventory')).cached, true)
        assert.equal((await app('inventory', { refresh: true })).cached, false)
        await app('configure', { cacheMinutes: 0 })
        assert.equal((await app('inventory')).cached, false)
        await app('configure', { cacheMinutes: 10 })
      })
      await t.test(
        'O perfil local isola as pastas e o servidor MCP só registra as ferramentas pessoais previstas.',
        async () => {
          const otherUrl = new URL(url)
          otherUrl.searchParams.set('application_name', 'nexo-other-test')
          const other = await database({ DATABASE_URL: otherUrl.href })
          try {
            assert.equal((await storageRequest(other.store, 'storage_inventory', { projectId })).root, null)
          } finally {
            await other.close()
          }
          const { localMcp } = await import('../server/local-mcp.js')
          const endpoint = await localMcp(db)
          const client = new Client({ name: 'Codex CLI', version: '1.0.0' })
          const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), {
            requestInit: { headers: { authorization: 'Bearer ' + endpoint.token } },
          })
          try {
            await client.connect(transport)
            const names = (await client.listTools()).tools
              .map((t) => t.name)
              .filter((n) => n.startsWith('storage_'))
            assert.deepEqual(names.sort(), Object.keys(storageActions).sort())
            const call = await client.callTool({ name: 'storage_inventory', arguments: { projectId } })
            const content = CallToolResultSchema.parse(call).content[0]
            assert.equal(content.type, 'text')
            assert.equal(JSON.parse(content.text).items.length, 3)
            assert.ok(!content.text.includes(home))
            await transport.terminateSession()
          } finally {
            await client.close()
            await endpoint.close()
          }
        },
      )
      await t.test('O MCP pessoal sugere e o app protege. Convites não têm acesso.', async () => {
        assert.deepEqual(Object.keys(storageActions).sort(), [
          'storage_create',
          'storage_inventory',
          'storage_suggest',
        ])
        for (const op of Object.keys(storageActions) as (keyof typeof storageActions)[]) {
          for (const role of ['viewer', 'editor', 'agent'] as const) assert.equal(canUseTool(role, op), false)
        }
        assert.ok(!JSON.stringify(await mcp('storage_inventory')).includes(home))
        await assert.rejects(mcp('storage_inventory', { root: home }))
        const id = (await app('inventory')).items.find((i) => i.path === cache)!.id
        const suggestion = { id, reason: 'Build encerrada', agent: 'Vega' }
        await assert.rejects(mcp('storage_suggest', { ...suggestion, agent: 'Outra' }), { status: 403 })
        await assert.rejects(app('suggest', suggestion), { status: 403 })
        await mcp('storage_suggest', suggestion)
        assert.equal((await app('inventory')).items.find((i) => i.id === id)?.suggestion?.agent, 'Vega')
        await app('mark', { id, keep: true })
        await assert.rejects(mcp('storage_suggest', suggestion), { status: 409 })
        await assert.rejects(app('preview', { id }), { status: 409 })
        await app('mark', { id, keep: false })
        await access(cache)
      })
      await t.test(
        'Mudança após a prévia invalida o token. A confirmação move o cache para a Lixeira.',
        async () => {
          const id = (await app('inventory')).items.find((i) => i.path === cache)!.id
          const initial = (await app('preview', { id })).preview!
          assert.equal((await app('inventory')).preview, undefined)
          await writeFile(join(cache, 'chunk'), 'novos')
          await assert.rejects(app('clean', { id, token: initial.token, confirm: true }), { status: 409 })
          const ticket = (await app('preview', { id })).preview!
          await assert.rejects(app('clean', { id, token: ticket.token, confirm: false }))
          await app('clean', { id, token: ticket.token, confirm: true })
          await assert.rejects(access(cache))
          const trash = join(home, '.Trash')
          assert.equal(await readFile(join(trash, (await readdir(trash))[0], 'chunk'), 'utf8'), 'novos')
          await assert.rejects(app('clean', { id, token: ticket.token, confirm: true }))
        },
      )
      await t.test(
        'A worktree permanece enquanto houver mudanças ignoradas, locais, bloqueio ou commits pendentes.',
        async () => {
          const branch = 'nexo/prova'
          await assert.rejects(mcp('storage_create', { branch: 'nexo/../fora', agent: 'Vega' }))
          await assert.rejects(mcp('storage_create', { branch, agent: 'Vega', path: home }))
          const created = await mcp('storage_create', { branch, agent: 'Vega' })
          const path = join(home, '.codex', 'worktrees', 'nexo-prova', 'Exemplo local')
          assert.ok('path' in created && created.path === path && created.id)
          const id = created.id
          const initial = (await app('preview', { id })).preview!
          await writeFile(join(path, 'ignorado'), 'chave privada')
          await assert.rejects(app('clean', { id, token: initial.token, confirm: true }), { status: 409 })
          await rm(join(path, 'ignorado'))
          await git(root, 'worktree', 'lock', path)
          await assert.rejects(app('preview', { id }), { status: 409 })
          await git(root, 'worktree', 'unlock', path)
          await git(path, 'update-index', '--assume-unchanged', 'README.md')
          await assert.rejects(app('preview', { id }), { status: 409 })
          await git(path, 'update-index', '--no-assume-unchanged', 'README.md')
          await writeFile(join(path, 'README.md'), 'novo')
          await assert.rejects(app('preview', { id }), { status: 409 })
          await git(path, 'commit', '-am', 'Alteração')
          await assert.rejects(app('preview', { id }), { status: 409 })
          await git(root, 'merge', '--ff-only', branch)
          const ticket = (await app('preview', { id })).preview!
          await app('clean', { id, token: ticket.token, confirm: true })
          await assert.rejects(access(path))
          assert.ok(await git(root, 'rev-parse', '--verify', 'refs/heads/' + branch))
          const { rows } = await db.pool.query(
            'SELECT actor,action FROM nexo_activity WHERE "projectId"=$1',
            [projectId],
          )
          assert.ok(rows.some((r) => r.actor === 'Vega' && r.action.includes('worktree')))
          assert.ok(rows.some((r) => r.actor === 'Vega' && r.action.includes('sugeriu')))
          assert.ok(!JSON.stringify(rows).includes(home))
        },
      )
      await t.test(
        'Worktrees externas, caminhos redirecionados e caches aninhados não podem ser limpos.',
        async () => {
          const external = join(home, 'fora')
          await git(root, 'worktree', 'add', '-b', 'fora', external, 'HEAD')
          await symlink(external, join(home, '.codex', 'worktrees', 'redirecionado'))
          await assert.rejects(app('create', { branch: 'redirecionado' }), { status: 409 })
          await mkdir(cache, { recursive: true })
          await symlink(external, join(cache, 'externo'))
          const report = await app('inventory', { refresh: true })
          for (const path of [external, cache]) {
            const item = report.items.find((x) => x.path === path)
            assert.ok(item)
            await assert.rejects(app('preview', { id: item.id }), { status: 409 })
          }
          await access(external)
          await access(cache)
        },
      )
      await t.test('Desvinculação, autorização de agente e bloqueio do projeto.', async () => {
        const p = await store.updateProject({
          projectId,
          version: project.version,
          allowedAgents: ['Vega'],
          allowedProviders: ['Codex'],
        })
        await assert.rejects(mcp('storage_create', { branch: 'outra', agent: 'Vega' }, 'Claude'), {
          status: 403,
        })
        assert.deepEqual((await app('configure', { root: null })).items, [])
        await store.updateProject({ projectId, version: p.version, locked: true })
        await assert.rejects(app('configure', { root }), { status: 409 })
      })
    } finally {
      await db.close()
    }
  },
)
