import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pool } from 'pg'

// Módulos sem suíte própria. Tudo roda em pastas temporárias: nenhum teste toca o perfil real.
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'nexo-modules-')))
process.env.NEXO_HOME = join(sandbox, 'home')
test.after(() => rmSync(sandbox, { recursive: true, force: true }))

test('admin-permissions liga, propõe convite e desliga por projeto, com arquivo privado', async () => {
  const { bindAdmin, adminEnabled, appPermissions, propose, profileDirectory } =
    await import('../server/admin-permissions.js')
  const pool = new Pool()
  const projectId = randomUUID()
  bindAdmin(pool, { DATABASE_URL: 'postgresql://x@localhost/db' } as never, join(sandbox, 'admin'))
  assert.equal(adminEnabled(projectId, pool), false)
  assert.throws(() => propose(projectId, pool, { name: 'Ana', role: 'agent', days: 7 }), { status: 403 })
  assert.deepEqual(appPermissions(pool, { projectId, enabled: true }), { enabled: true })
  propose(projectId, pool, { name: 'Ana', role: 'agent', days: 7 })
  assert.deepEqual(appPermissions(pool, { projectId }).invitation, { name: 'Ana', role: 'agent', days: 7 })
  const dir = profileDirectory(pool)!
  assert.equal(statSync(join(dir, projectId + '.json')).mode & 0o777, 0o600)
  assert.throws(() => propose(projectId, pool, { name: 'A\u0007na', role: 'agent', days: 7 }))
  assert.throws(() => propose(projectId, pool, { name: 'Ana', role: 'dono', days: 7 }))
  appPermissions(pool, { projectId, enabled: false })
  assert.equal(adminEnabled(projectId, pool), false)
  assert.deepEqual(readdirSync(dir), [])
  // Outro perfil de banco tem permissões separadas.
  const other = new Pool()
  bindAdmin(other, { DATABASE_URL: 'postgresql://y@localhost/db' } as never, join(sandbox, 'admin'))
  assert.notEqual(profileDirectory(other), dir)
  await Promise.all([pool.end(), other.end()])
})

test('storage-git aceita só o checkout principal e cria worktree na pasta do Codex', async (t) => {
  const home = process.env.HOME
  process.env.HOME = join(sandbox, 'user')
  mkdirSync(process.env.HOME)
  t.after(() => {
    process.env.HOME = home
  })
  const { inspectRoot, createWorktree, scanStorage } = await import('../server/storage-git.js')
  const repo = join(sandbox, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  git(
    '-c',
    'user.name=Teste',
    '-c',
    'user.email=teste@example.test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  )
  assert.equal(await inspectRoot(repo), repo)
  await assert.rejects(inspectRoot('relativo/repo'), { status: 400 })
  mkdirSync(join(repo, 'sub'))
  await assert.rejects(inspectRoot(join(repo, 'sub')), { status: 422 })
  await assert.rejects(inspectRoot(join(sandbox, 'nada')), { status: 422 })
  await createWorktree(repo, 'feat/teste')
  const tree = join(process.env.HOME, '.codex', 'worktrees', 'feat-teste', 'repo')
  assert.equal(statSync(tree).isDirectory(), true)
  await assert.rejects(createWorktree(repo, 'feat/teste'), { status: 409 })
  await assert.rejects(createWorktree(repo, 'nome inválido'), { status: 409 })
  assert.ok(Array.isArray(await scanStorage(repo)))
})

test('setup lista perfis sem expor credenciais e members gera hash estável', async () => {
  const { profiles } = await import('../server/setup.js')
  const empty = profiles(undefined)
  assert.equal(empty.active, null)
  assert.deepEqual(empty.available, [])
  const { hash, accessCache } = await import('../server/members.js')
  assert.equal(hash('nx_a'), hash('nx_a'))
  assert.match(hash('nx_a'), /^[a-f0-9]{64}$/)
  assert.equal(accessCache.size, 0)
})
