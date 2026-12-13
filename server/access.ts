import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import type { DB } from './connection.js'
import { actions, problem } from './actions.js'

export type Access = {
  id: string
  projectId: string
  name: string
  role: 'viewer' | 'editor' | 'agent'
  expiresAt: string
  revokedAt: string | null
}
const projection = 'id,"projectId",name,role,"expiresAt","revokedAt"'
const deny = (): never => {
  throw Object.assign(Error('Acesso negado para esta identidade ou projeto.'), { status: 400 })
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const active = 'm."revokedAt" IS NULL AND m."expiresAt">now() AND p."deletedAt" IS NULL'
export async function migrateAccess(pool: DB['pool']) {
  await pool.query(`
 SELECT pg_advisory_xact_lock(hashtextextended('nexo:access', 0));
 CREATE TABLE IF NOT EXISTS nexo_members(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
 name text NOT NULL,role text NOT NULL CHECK(role IN ('viewer','editor','agent')),
 hash text NOT NULL UNIQUE,"expiresAt" timestamptz NOT NULL,"revokedAt" timestamptz,"createdAt" timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS nexo_members_project ON nexo_members("projectId","createdAt" DESC);
 CREATE TABLE IF NOT EXISTS nexo_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,"projectId" uuid NOT NULL, "memberId" uuid NOT NULL,
 name text NOT NULL,role text NOT NULL,operation text NOT NULL,"taskId" uuid, outcome text NOT NULL,
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp());
 CREATE INDEX IF NOT EXISTS nexo_audit_project ON nexo_audit("projectId",id DESC);
 CREATE INDEX IF NOT EXISTS nexo_audit_member ON nexo_audit("memberId",id DESC);`)
}
export async function authenticateMcp(db: DB, token: string): Promise<Access | null> {
  if (!/^nx_[a-f0-9]{64}$/.test(token)) return null
  const { rows } = await db.pool.query<Access>(
    `SELECT m.id,m."projectId",m.role,m.name,m."expiresAt",m."revokedAt"
 FROM nexo_members m JOIN nexo_projects p ON p.id=m."projectId" WHERE m.hash=$1 AND ${active}
 AND (m.role!='agent' OR (EXISTS(SELECT FROM nexo_agents a WHERE a."projectId"=p.id AND a.name=m.name
 AND (jsonb_array_length(to_jsonb(p."allowedAgents"))=0 OR to_jsonb(p."allowedAgents") ? a.name)
 AND (jsonb_array_length(to_jsonb(p."allowedProviders"))=0 OR to_jsonb(p."allowedProviders") ? a.provider))))`,
    [hash(token)],
  )
  return rows[0] ?? null
}
const scoped = z.object({ projectId: z.uuid() })
export async function manageAccess(db: DB, op: string, raw: unknown) {
  const { projectId } = scoped.parse(raw)
  const pool = db.pool
  if (op === 'members') {
    const members = (
      await pool.query(
        `SELECT ${projection} FROM nexo_members WHERE "projectId"=$1 ORDER BY "createdAt" DESC`,
        [projectId],
      )
    ).rows
    const audit = (
      await pool.query('SELECT * FROM nexo_audit WHERE "projectId"=$1 ORDER BY id DESC LIMIT 250', [
        projectId,
      ])
    ).rows
    return { members, audit }
  }
  if (op === 'invite') {
    const { name, role, days } = scoped
      .extend({
        name: z
          .string()
          .trim()
          .min(1)
          .max(90)
          .regex(/^[^\x00-\x1f]+$/),
        role: z.enum(['viewer', 'editor', 'agent']),
        days: z.number().int().min(1).max(365),
      })
      .parse(raw)
    const token = 'nx_' + randomBytes(32).toString('hex')
    const { rows } = await pool.query(
      `WITH m AS (INSERT INTO nexo_members ("projectId",name,role,hash,"expiresAt")
 SELECT p.id,$2,$3,$4,now()+$5::int*interval '1 day' FROM nexo_projects p WHERE p.id=$1 AND p."deletedAt" IS NULL
 AND ($3!='agent' OR EXISTS(SELECT FROM nexo_agents a WHERE a."projectId"=p.id AND a.name=$2
 AND (jsonb_array_length(to_jsonb(p."allowedAgents"))=0 OR to_jsonb(p."allowedAgents") ? a.name)
 AND (jsonb_array_length(to_jsonb(p."allowedProviders"))=0 OR to_jsonb(p."allowedProviders") ? a.provider)))
 RETURNING ${projection}) INSERT INTO nexo_audit ("projectId","memberId",name,role,operation,outcome)
 SELECT "projectId",id,name,role,'invite','ok' FROM m RETURNING "memberId"`,
      [projectId, name, role, hash(token), days],
    )
    if (!rows.length) return deny()
    return { token }
  }
  if (op === 'revoke') {
    const { id } = scoped.extend({ id: z.uuid() }).parse(raw)
    const r = await pool.query(
      `WITH m AS (UPDATE nexo_members SET "revokedAt"=now() WHERE id=$2 AND "projectId"=$1 AND "revokedAt" IS NULL RETURNING *)
 INSERT INTO nexo_audit ("projectId","memberId",name,role,operation,outcome)
 SELECT "projectId",id,name,role,'revoke','ok' FROM m`,
      [projectId, id],
    )
    if (!r.rowCount) return deny()
    return { ok: true }
  }
  return deny()
}
type Op = keyof typeof actions
const reads = new Set<Op>([
  'list_projects',
  'get_context',
  'list_tasks',
  'get_task',
  'list_agents',
  'metrics',
  'github_events',
  'list_sessions',
])
const writes = new Set<Op>(['create_task', 'update_task', 'add_note', 'start_timer', 'stop_timer'])
const agentOps = new Set<Op>(['claim_next', 'release_session'])
export function canUseTool(role: Access['role'], name: Op) {
  return (
    reads.has(name) || (role !== 'viewer' && writes.has(name)) || (role === 'agent' && agentOps.has(name))
  )
}
async function audit<T>(db: DB, a: Access, op: string, taskId: string | null, fn: () => Promise<T>) {
  const {
    rows: [event],
  } = await db.pool.query(
    `INSERT INTO nexo_audit ("projectId","memberId",name,role,operation,"taskId",outcome) VALUES($1,$2,$3,$4,$5,$6,'pending') RETURNING id`,
    [a.projectId, a.id, a.name, a.role, op, taskId],
  )
  let state = 'error',
    linked = taskId
  try {
    const r = await fn()
    if (
      (op === 'create_task' || op === 'claim_next') &&
      r &&
      typeof r === 'object' &&
      'id' in r &&
      typeof r.id === 'string'
    )
      linked = r.id
    state = 'ok'
    return r
  } finally {
    await db.pool.query('UPDATE nexo_audit SET outcome=$1, "taskId"=$3 WHERE id=$2', [
      state,
      event.id,
      linked,
    ])
  }
}
export function gateFor(db: DB, a: Access) {
  return async (name: Op, raw: unknown, invoke: (input: unknown) => Promise<unknown>) => {
    const x = { ...(raw as Record<string, unknown>) }
    const pid = a.projectId
    const taskId = z.uuid().optional().parse(x.taskId)
    if (
      !canUseTool(a.role, name) ||
      ('projectId' in x && x.projectId !== pid) ||
      'replaceSessionId' in x ||
      'locked' in x
    )
      return deny()
    if (
      taskId &&
      !(
        await db.pool.query(
          'SELECT 1 FROM nexo_tasks WHERE id=$1 AND "projectId"=$2 AND "deletedAt" IS NULL',
          [taskId, pid],
        )
      ).rowCount
    )
      return deny()
    if (name === 'list_projects') return (await db.store.listProjects()).filter((p) => p.id === pid)
    if (name === 'get_context' || name === 'claim_next') x.agent = a.name
    if (name === 'add_note') x.author = a.name
    if (writes.has(name) && name !== 'add_note') x.actor = a.name
    if (a.role === 'agent' && writes.has(name) && typeof x.assignee === 'string' && x.assignee !== a.name)
      return deny()
    if (reads.has(name)) return invoke(x)
    return audit(db, a, name, taskId || null, () => invoke(x))
  }
}

const assets = new Map([
  ['/guest/', ['guest.html', 'text/html;charset=utf-8']],
  ['/guest/guest.js', ['guest.js', 'text/javascript']],
  ['/guest/guest.css', ['guest.css', 'text/css']],
  ['/guest/mark.svg', ['mark.svg', 'image/svg+xml']],
  ['/guest/geist.woff2', ['geist.woff2', 'font/woff2']],
  ['/guest/licenses.txt', ['licenses.txt', 'text/plain;charset=utf-8']],
])
export async function guestWeb(db: DB, req: IncomingMessage, res: ServerResponse) {
  const url = req.url || ''
  const reply = (code: number, data: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
  )
  try {
    if (url === '/guest') {
      res.writeHead(302, { Location: '/guest/' })
      res.end()
      return
    }
    const asset = assets.get(url)
    if (asset && req.method === 'GET') {
      const file = readFileSync(join(__dirname, 'public', asset[0]))
      res.writeHead(200, { 'Content-Type': asset[1] })
      res.end(file)
      return
    }
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return reply(404, {})
    if (
      req.headers.origin &&
      !['http://' + req.headers.host, 'https://' + req.headers.host].includes(req.headers.origin)
    )
      return reply(403, {})
    const access = await authenticateMcp(
      db,
      req.headers.authorization?.match(/^Bearer (nx_[a-f0-9]{64})$/)?.[1] || '',
    )
    if (!access || access.role === 'agent')
      return reply(401, { message: 'Convite inválido, revogado ou vencido.' })
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > 32768) return reply(413, {})
      chunks.push(chunk)
    }
    const input = JSON.parse(Buffer.concat(chunks).toString())
    if (url === '/guest/board' || url === '/guest/login') {
      const get = async () => {
        const b = await db.store.board(access.projectId)
        const project = b.projects.find((p) => p.id === access.projectId)
        if (!project) return deny()
        const { id, key, name, description, columns, locked } = project
        return {
          member: { role: access.role, name: access.name },
          project: { id, key, name, description, columns, locked },
          tasks: b.tasks.map(
            ({
              id,
              number,
              title,
              description,
              handoff,
              steps,
              status,
              columnId,
              locked,
              version,
              assignee,
              intervention,
            }) => ({
              id,
              number,
              title,
              description,
              handoff,
              steps,
              status,
              columnId,
              locked,
              version,
              assignee,
              intervention,
            }),
          ),
          notes: b.notes
            .filter((n) => n.kind === 'comment')
            .map(({ id, taskId, author, body, kind }) => ({ id, taskId, author, body, kind })),
        }
      }
      return reply(200, url === '/guest/login' ? await audit(db, access, 'login', null, get) : await get())
    }
    const op = url.slice('/guest/'.length) as Op
    if (!['add_note', 'create_task', 'update_task'].includes(op) || !Object.hasOwn(actions, op))
      return reply(403, {})
    if (
      op !== 'add_note' &&
      Object.keys(input).some(
        (k) =>
          !['projectId', 'taskId', 'title', 'actor', 'steps', 'status', 'columnId', 'version'].includes(k),
      )
    )
      return reply(403, {})
    if (op === 'add_note') input.kind = 'comment'
    await gateFor(db, access)(op, input, (x) => actions[op].run(db.store, x))
    return reply(200, { ok: true })
  } catch (e) {
    const p = problem(e, 'guest')
    return reply(p.status, { message: p.message })
  }
}
