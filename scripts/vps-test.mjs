import { strict as assert } from 'node:assert'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { database, readConfig } from '../server/connection.ts'
import { profiles } from '../server/setup.ts'
import { manageAccess } from '../server/access.ts'
import { health } from '../server/health.ts'

const {
  NEXO_DEPLOY_DIR: dir,
  NEXO_DB_PORT: port,
  NEXO_HTTP_PORT: http,
  NEXO_COMPOSE_PROJECT: name,
} = process.env
assert.ok(/^nexo-test-[a-f0-9]{16}$/.test(name) && /\.test-vps\.[a-zA-Z0-9]{8}\/server$/.test(dir))
assert.equal(readFileSync(join(dir, '.managed'), 'utf8').trim(), name)
const password = readFileSync(join(dir, '..', 'key'), 'utf8').trim()
assert.ok(/^[a-f0-9]{64}$/.test(password) && /^\d+$/.test(port) && /^\d+$/.test(http))
const saved = readConfig()
assert.equal(statSync(join(process.env.NEXO_HOME, 'config.env')).mode & 0o777, 0o600)
assert.ok(saved?.DATABASE_URL === 'postgresql://nexo_app:' + password + '@127.0.0.1:55439/nexo')
const active = profiles(saved).active
assert.equal(active.ssh, 'teste-vps')
assert.equal(active.remoteUrl, 'http://127.0.0.1:47832/mcp')
assert.ok(!JSON.stringify(active).includes(password))
assert.equal(
  profiles({ ...saved, NEXO_REMOTE_URL: 'https://user:pass@nexo.example.org/mcp' }).active.remoteUrl,
  undefined,
)
const db = await database({
  DATABASE_URL: 'postgresql://nexo_app:' + password + '@127.0.0.1:' + port + '/nexo',
})
const base = 'http://127.0.0.1:' + http
const auth = (token) => ({ authorization: 'Bearer ' + token, 'content-type': 'application/json' })
const post = (route, token) => fetch(base + route, { method: 'POST', headers: auth(token), body: '{}' })
try {
  const {
    rows: [role],
  } = await db.pool.query(
    "SELECT current_user='nexo_app' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AS valid FROM pg_roles WHERE rolname=current_user",
  )
  assert.equal(role.valid, true)
  const monitor = await health(db)
  assert.equal(monitor.postgres.online, true)
  assert.equal(monitor.remote?.url, base + '/mcp')
  assert.equal(monitor.remote?.online, true)
  assert.equal(monitor.remote?.redis.online, true)
  assert.ok(monitor.remote?.redis.uptimeSeconds >= 0)
  const { id: projectId } = await db.store.createProject({ key: 'VPS', name: 'Equipe' })
  const { id: other } = await db.store.createProject({ key: 'ISO', name: 'Reservado' })
  const agent = 'Aline'
  await db.store.createAgent({ projectId, name: agent, provider: 'Codex' })
  const { token } = await manageAccess(db, 'invite', { name: agent, projectId, role: 'agent', days: 1 })
  const { token: guest } = await manageAccess(db, 'invite', {
    name: 'Convidado',
    projectId,
    role: 'viewer',
    days: 1,
  })
  assert.equal((await post('/mcp', guest)).status, 401)
  assert.equal((await post('/guest/login', token)).status, 401)
  const view = await post('/guest/login', guest)
  assert.equal(view.status, 200)
  assert.equal((await view.json()).project.id, projectId)
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: { headers: auth(token) },
  })
  const client = new Client({ name: 'Codex CLI', version: '1.0.0' })
  try {
    await client.connect(transport)
    const projects = await client.callTool({ name: 'list_projects', arguments: {} })
    assert.deepEqual(
      JSON.parse(projects.content[0].text).map((p) => p.id),
      [projectId],
    )
    const denied = await client.callTool({ name: 'list_tasks', arguments: { projectId: other } })
    assert.equal(denied.isError, true)
    const task = await client.callTool({
      name: 'create_task',
      arguments: { projectId, title: 'Receber atualização' },
    })
    assert.ok(!task.isError)
    const { members } = await manageAccess(db, 'members', { projectId })
    await manageAccess(db, 'revoke', { projectId, id: members.find((m) => m.role === 'agent').id })
    const response = await fetch(base + '/mcp', {
      method: 'POST',
      headers: { ...auth(token), 'mcp-session-id': transport.sessionId },
      body: '{}',
    })
    assert.equal(response.status, 401)
  } finally {
    await client.close()
  }
} finally {
  await db.close()
}
