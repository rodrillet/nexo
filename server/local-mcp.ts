import { createServer, type IncomingMessage } from 'node:http'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { createMcpServer } from './mcp-tools.js'
import { home, type DB } from './connection.js'
import { asksProject } from './conversation.js'
import { authenticateMcp, gateFor, guestWeb } from './access.js'

type RemoteOptions = {
  domain?: string
  hostPort: number
  webhook?: (req: IncomingMessage) => Promise<number>
  ready: () => boolean
  admit: (address: string) => Promise<boolean>
}

export async function localMcp(db: DB) {
  const tokenPath = join(home, 'mcp-token')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (!existsSync(tokenPath))
    writeFileSync(tokenPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  const token = readFileSync(tokenPath, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Chave MCP inválida.')
  const endpoint = await serve(db, { token })
  return { ...endpoint, token }
}

// A VPS accepts only scoped credentials. Never load the Mac's private key here.
export function remoteMcp(db: DB, remote: RemoteOptions) {
  return serve(db, { remote })
}

type Session = {
  owner: string
  transport: StreamableHTTPServerTransport
  close: () => Promise<void>
  touched: number
}

async function serve(
  db: DB,
  options: { token: string; remote?: never } | { remote: RemoteOptions; token?: never },
) {
  const remote = options.remote
  const expected = options.token ? Buffer.from(options.token) : undefined
  const sessions = new Map<string, Session>()
  let opening = 0
  let host = ''
  function permitted(req: IncomingMessage) {
    if (req.headers.host === host) return true
    return (
      !!remote?.domain && req.headers.host === remote.domain && req.headers['x-forwarded-proto'] === 'https'
    )
  }
  const http = createServer(async (req, res) => {
    function fail(status: number) {
      if (res.headersSent) {
        res.end()
        return
      }
      res.writeHead(status)
      res.end()
    }
    let fresh: StreamableHTTPServerTransport | undefined
    let release: (() => Promise<void>) | undefined
    try {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      if (!permitted(req)) return fail(403)
      if (remote && req.url === '/healthz' && req.headers.host === host && req.method === 'GET') {
        return fail(remote.ready() ? 200 : 503)
      }
      const path = req.url?.split('?', 1)[0] || ''
      const guest = path === '/guest' || path.startsWith('/guest/')
      const webhook = remote?.webhook && req.url === '/github/webhook'
      if (!guest && ((!webhook && req.url !== '/mcp') || req.headers.origin)) return fail(403)
      if (remote) {
        const address =
          req.headers.host === remote.domain
            ? String(req.headers['x-forwarded-for'] || '')
                .split(',')
                .at(-1)!
                .trim()
            : req.socket.remoteAddress || 'local'
        if (!(await remote.admit(address))) return fail(429)
        if (webhook && remote.webhook) return fail(await remote.webhook(req))
      }
      if (guest) {
        await guestWeb(db, req, res)
        return
      }
      const auth = /^Bearer ([^\s]{1,512})$/i.exec(req.headers.authorization || '')?.[1]
      if (!auth) return fail(401)
      const candidate = Buffer.from(auth)
      const personal =
        !!expected && candidate.length === expected.length && timingSafeEqual(expected, candidate)
      const access = personal ? null : await authenticateMcp(db, auth)
      if (!personal && access?.role !== 'agent') return fail(401)
      const owner = createHash('sha256').update(auth).digest('hex')
      const key = req.headers['mcp-session-id']
      if (Array.isArray(key)) return fail(400)
      let body: unknown
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return fail(415)
        let bytes = 0
        const chunks: Buffer[] = []
        for await (const b of req) {
          bytes += b.length
          if (bytes > 1_600_000) return fail(413)
          chunks.push(b)
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString())
        } catch {
          return fail(400)
        }
      }
      if (key) {
        const active = sessions.get(key)
        if (!active || active.owner !== owner) return fail(404)
        active.touched = Date.now()
        await active.transport.handleRequest(req, res, body)
        return
      }
      if (!isInitializeRequest(body)) return fail(400)
      if (sessions.size + opening >= 64) {
        const stale = [...sessions.values()].find((s) => Date.now() - s.touched > 30 * 60 * 1000)
        if (!stale) return fail(429)
        await stale.close()
        if (sessions.size + opening >= 64) return fail(429)
      }
      opening++
      try {
        const { server, dispose } = createMcpServer(
          async () => db,
          undefined,
          async () => {
            const active = transport.sessionId && sessions.get(transport.sessionId)
            if (!active || Date.now() - active.touched >= 120000) return false
            if (personal) return true
            const current = await authenticateMcp(db, auth)
            return current?.role === 'agent' && current.id === access?.id
          },
          access ? gateFor(db, access) : undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          () => asksProject(home),
        )
        let closing: Promise<void> | undefined
        const close = () =>
          (closing ??= (async () => {
            if (transport.sessionId) sessions.delete(transport.sessionId)
            await dispose()
            await server.close()
          })())
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          enableJsonResponse: true,
          onsessioninitialized: (id) => {
            sessions.set(id, { owner, transport, close, touched: Date.now() })
          },
          onsessionclosed: async (id) => {
            sessions.delete(id)
            await dispose()
          },
        })
        fresh = transport
        release = close
        await server.connect(transport)
        await transport.handleRequest(req, res, body)
        if (!transport.sessionId) await close()
      } finally {
        opening--
      }
    } catch {
      await release?.().catch(() => {})
      await fresh?.close().catch(() => {})
      fail(503)
    }
  })
  const port = remote ? 47832 : Number(process.env.NEXO_MCP_PORT ?? 47831)
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, remote ? '0.0.0.0' : '127.0.0.1', () => {
      const addr = http.address()
      if (addr && typeof addr !== 'string') host = '127.0.0.1:' + (remote?.hostPort || addr.port)
      resolve()
    })
  })
  const expiry = setInterval(() => {
    for (const active of sessions.values())
      if (Date.now() - active.touched >= 30 * 60 * 1000) void active.close().catch(() => {})
  }, 60_000).unref()
  return {
    url: (remote?.domain ? 'https://' + remote.domain : 'http://' + host) + '/mcp',
    async close() {
      clearInterval(expiry)
      http.close()
      http.closeAllConnections()
      await Promise.allSettled([...sessions.values()].map((s) => s.close()))
    },
  }
}
