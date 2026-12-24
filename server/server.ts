import { attention, attentionMark, desktopIdentity, inbox, listRecipients } from './attention.js'
import { addWebhook, listWebhooks, removeWebhook } from './webhooks.js'
import { draftRequest, submitDraft } from './drafts.js'
import { storageRequest } from './storage.js'
import { memoryRequest } from './memory-import.js'
import { appPermissions } from './admin-permissions.js'
import { manageAccess } from './access.js'
import { health } from './health.js'
import { createServer, type ServerResponse } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { z } from 'zod'
import { actions, problem } from './actions.js'
import { configure, profiles } from './setup.js'
import { localMcp } from './local-mcp.js'
import { installAgents } from './agents-install.js'
import { database, home, readConfig, type DB } from './connection.js'

const settings = z.object({
  last: z.uuid().optional(),
  sound: z.boolean().optional(),
  bookmarks: z.array(z.uuid()).max(500).optional(),
  views: z
    .record(
      z.uuid(),
      z.object({
        priority: z.array(z.string()),
        label: z.array(z.string()),
        special: z.array(z.string()),
        sort: z.string(),
        scope: z.string(),
        agent: z.string(),
      }),
    )
    .optional(),
  saved: z
    .array(
      z
        .object({
          id: z.string().regex(/^[a-z0-9]{6,16}$/),
          name: z.string().trim().min(1).max(60),
          projectId: z.uuid().optional(),
          filter: z
            .object({
              priority: z.array(z.string().max(16)).max(8),
              label: z.array(z.string().max(64)).max(50),
              special: z.array(z.string().max(64)).max(20),
              scope: z.string().max(16),
              agent: z.string().max(120),
            })
            .strict(),
          layout: z
            .object({
              view: z.enum(['board', 'list']),
              group: z.enum(['stage', 'assignee', 'priority', 'origin', 'situation']),
              sort: z.string().max(40),
              hidden: z.array(z.string().max(16)).max(16),
              done: z.enum(['all', 'week', 'none']),
              empty: z.boolean(),
            })
            .strict(),
        })
        .strict(),
    )
    .max(40)
    .optional(),
  theme: z.enum(['dark', 'light', 'system']).optional(),
  layouts: z
    .record(
      z.uuid(),
      z
        .object({
          view: z.enum(['board', 'list']),
          collapsed: z.array(z.string().max(130)).max(64),
          group: z.enum(['stage', 'assignee', 'priority', 'origin', 'situation']).optional(),
          sort: z.string().max(40).optional(),
          hidden: z.array(z.string().max(16)).max(16).optional(),
          done: z.enum(['all', 'week', 'none']).optional(),
          empty: z.boolean().optional(),
        })
        .strict(),
    )
    .optional(),
  name: z.string().trim().min(1).max(120).optional(),
  collapsed: z.boolean().optional(),
  photo: z
    .string()
    .max(500000)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/)
    .nullable()
    .optional(),
  autoSync: z.boolean().optional(),
  askProject: z.boolean().optional(),
  density: z.enum(['normal', 'compact']).optional(),
  contrast: z.enum(['normal', 'high']).optional(),
  detail: z.enum(['drawer', 'dialog', 'page']).optional(),
  hidden: z.array(z.uuid()).max(100).optional(),
})
const prefsFile = join(home, 'preferences.json')
function readPreferences() {
  try {
    return settings.parse(JSON.parse(readFileSync(prefsFile, 'utf8')))
  } catch {
    return {}
  }
}
const streams = new Set<ServerResponse>()
let releaseListener: (() => void) | undefined
let closing = false
let online = false
function send(event: string) {
  for (const res of streams) res.write('data: ' + event + '\n\n')
}
async function listen(db: DB) {
  try {
    const client = await db.pool.connect()
    let released = false
    const lost = () => {
      if (released) return
      released = true
      online = false
      send('offline')
      client.release(true)
      if (!closing && !db.pool.ending)
        setTimeout(() => {
          if (!db.pool.ending) void listen(db)
        }, 3000).unref()
    }
    releaseListener = lost
    client.on('error', lost)
    client.on('end', lost)
    client.on('notification', ({ payload }) =>
      send(payload && z.uuid().safeParse(payload).success ? 'change:' + payload : 'change'),
    )
    try {
      await client.query('LISTEN nexo_change')
      online = true
      send('online')
    } catch {
      lost()
    }
  } catch {
    if (!closing && !db.pool.ending)
      setTimeout(() => {
        if (!db.pool.ending) void listen(db)
      }, 3000).unref()
  }
}
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
}
async function start() {
  let db: DB | undefined,
    desktopId = ''
  let mcp: Awaited<ReturnType<typeof localMcp>> | undefined
  let startupError = ''
  let dbConfig = readConfig()
  let connecting = false
  async function connect() {
    connecting = true
    try {
      startupError = ''
      dbConfig = readConfig()
      if (!dbConfig) return
      const source = await database(dbConfig)
      try {
        desktopId = await desktopIdentity(source.pool, readPreferences().name || 'Você')
      } catch (e) {
        await source.close()
        throw e
      }
      db = source
      mcp = await localMcp(db).catch(() => undefined)
      void listen(db)
    } catch (e) {
      startupError = (e as Error).message
    } finally {
      connecting = false
    }
  }
  await connect()
  let syncing = false
  const syncErrors = new Set<string>()
  async function sync() {
    if (!db || !online || syncing || readPreferences().autoSync === false) return
    syncing = true
    try {
      const source = db
      const projects = await source.store.listProjects()
      for (const p of projects) {
        if (closing || db !== source) break
        if (!p.repo || p.locked) continue
        try {
          await actions.github_sync.run(db.store, { projectId: p.id })
          syncErrors.delete(p.id)
        } catch {
          syncErrors.add(p.id)
        }
      }
    } catch {
    } finally {
      syncing = false
      send('change')
    }
  }
  const initialSync = setTimeout(sync, 15000)
  const repeatSync = setInterval(sync, 300000)
  const prefix = '/' + randomBytes(24).toString('hex') + '/'
  let host = ''
  const web = createServer(async (req, res) => {
    const end = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    const url = req.url || ''
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      !url.startsWith(prefix)
    )
      return end(403, {})
    const op = url.slice(prefix.length) || 'index.html'
    try {
      if (req.method === 'GET' && op === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        res.write('retry: 2500\ndata: ' + (online ? 'online' : 'offline') + '\n\n')
        streams.add(res)
        res.on('close', () => streams.delete(res))
        return
      }
      if (req.method === 'GET' && /^[a-zA-Z0-9_.-]+$/.test(op) && Object.hasOwn(mime, extname(op))) {
        try {
          const file = readFileSync(join(__dirname, 'public', op))
          res.writeHead(200, { 'Content-Type': mime[extname(op)] })
          res.end(file)
        } catch {
          end(404, {})
        }
        return
      }
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return end(403, {})
      let length = 0
      const chunks: Buffer[] = []
      for await (const b of req) {
        length += b.length
        if (length > 1_600_000) return end(413, { message: 'Texto muito longo.' })
        chunks.push(b)
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (op === 'init') {
        const preferences = readPreferences()
        const config = {
          mcpServers: { nexo: { command: process.execPath, args: [join(__dirname, 'mcp.cjs')] } },
        }
        return end(200, {
          desktopId,
          preferences,
          config,
          viaSSH: !!dbConfig?.NEXO_SSH_HOST,
          desktop: !!process.env.NEXO_DESKTOP,
          connections: profiles(dbConfig),
          configured: !!db,
          startupError,
          mcpUrl: mcp?.url,
        })
      }
      // The native host restarts its child process. During web development keep the same private URL.
      if (op === 'reconnect' && !process.env.NEXO_DESKTOP) {
        if (connecting) return end(409, { message: 'Reconexão em andamento.' })
        connecting = true
        const previous = db,
          previousMcp = mcp
        desktopId = ''
        db = undefined
        mcp = undefined
        releaseListener?.()
        syncErrors.clear()
        try {
          await previousMcp?.close()
          await previous?.close()
          await connect()
          send('reload')
          return end(200, { ok: true })
        } finally {
          connecting = false
        }
      }
      if (op === 'configure') return end(200, await configure(data))
      if (op === 'mcp_key') return end(200, { token: mcp?.token })
      if (op === 'install_agents')
        return end(
          200,
          await installAgents({ command: process.execPath, args: [join(__dirname, 'mcp.cjs')] }),
        )
      if (op === 'settings') {
        const prefs = { ...readPreferences(), ...settings.parse(data) }
        mkdirSync(home, { recursive: true, mode: 0o700 })
        if (db && data.name) await desktopIdentity(db.pool, prefs.name || 'Você')
        writeFileSync(prefsFile, JSON.stringify(prefs), { mode: 0o600 })
        return end(200, prefs)
      }
      if (!db) return end(503, { message: 'Configure a conexão com o PostgreSQL.' })
      if (op.startsWith('draft_')) return end(200, await draftRequest(db.store, op, data))
      if ((op === 'create_task' || op === 'update_task') && data?.draftId)
        return end(200, await submitDraft(db.store, op, data))
      if (op === 'inbox') return end(200, await inbox(db.pool, desktopId))
      if (op === 'attention' || op === 'attention_mark') {
        const today = new Date().toLocaleDateString('sv-SE')
        return end(
          200,
          op === 'attention'
            ? await attention(db.pool, desktopId, today)
            : await attentionMark(db.pool, desktopId, today, data),
        )
      }
      if (op === 'app_permissions') return end(200, appPermissions(db.pool, data))
      if (op.startsWith('storage_')) return end(200, await storageRequest(db.store, op, data))
      if (op.startsWith('memory_')) return end(200, await memoryRequest(db.store, op, data))
      if (op === 'health') return end(200, await health(db, mcp?.url))
      if (['members', 'invite', 'revoke'].includes(op)) return end(200, await manageAccess(db, op, data))
      if (op === 'task_page') return end(200, await db.store.detailPage(data))
      if (op === 'activity_page') return end(200, await db.store.activityPage(data))
      if (op === 'webhooks') return end(200, await listWebhooks(db.pool, data))
      if (op === 'webhook_add') return end(200, await addWebhook(db.pool, data))
      if (op === 'webhook_remove') return end(200, await removeWebhook(db.pool, data))
      if (op === 'board') {
        const snapshot = await db.store.boardSummary(z.uuid().optional().parse(data.projectId))
        const project = snapshot.projects.find((p) => p.id === data.projectId) || snapshot.projects[0]
        const git = project?.repo
          ? await actions.github_events.run(db.store, { projectId: project.id, limit: 1000 })
          : []
        const board = {
          ...snapshot,
          desktopId,
          recipients: project ? await listRecipients(db.pool, project.id) : [],
          git,
          syncError: project && syncErrors.has(project.id),
        }
        // Avisos de mudança sem efeito no quadro não reenviam nem re-renderizam o snapshot.
        const etag = createHash('sha1').update(JSON.stringify(board)).digest('base64url')
        if (data.etag === etag) return end(200, { unchanged: true, etag })
        return end(200, { ...board, etag })
      }
      if (!Object.hasOwn(actions, op)) return end(404, {})
      const result = await actions[op as keyof typeof actions].run(db.store, data)
      if (op === 'github_sync') syncErrors.delete(data.projectId)
      end(200, result)
    } catch (e) {
      const err = problem(e, op)
      end(err.status, err)
    }
  })
  const heart = setInterval(() => {
    for (const res of streams) res.write(': ping\n\n')
  }, 15000)
  const stop = () => {
    if (closing) return
    closing = true
    clearInterval(heart)
    clearInterval(repeatSync)
    clearTimeout(initialSync)
    releaseListener?.()
    for (const res of streams) res.end()
    web.close()
    web.closeAllConnections()
    setTimeout(() => process.exit(0), 4000).unref()
    void Promise.resolve(mcp?.close()).finally(async () => {
      await db?.close()
      process.exit(0)
    })
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  if (process.env.NEXO_DESKTOP) process.stdin.resume().once('end', stop)
  web.listen(0, '127.0.0.1', () => {
    const addr = web.address()
    if (addr && typeof addr !== 'string') {
      host = '127.0.0.1:' + addr.port
      console.log('NEXO_URL=http://' + host + prefix)
    }
  })
}
start().catch((e) => {
  console.log('NEXO_ERROR=' + (e instanceof Error ? e.message : 'Falha ao iniciar o Nexo.'))
  process.exit(1)
})
