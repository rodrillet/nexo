import { githubWebhook } from './github-webhook.js'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createClient } from 'redis'
import { database } from './connection.js'
import { startMonitor } from './health.js'
import { remoteMcp } from './local-mcp.js'

function secret(name: string) {
  const value = readFileSync('/run/secrets/' + name, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/.test(value)) throw Error('Credencial inválida.')
  return value
}

async function main() {
  const domain = process.env.NEXO_DOMAIN || ''
  const hostPort = Number(process.env.NEXO_HTTP_PORT || 47832)
  if (domain && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))
    throw Error()
  if (!Number.isInteger(hostPort) || hostPort < 1024 || hostPort > 65535) throw Error()
  const db = await database({
    DATABASE_URL: 'postgresql://nexo_app:' + secret('db_app') + '@postgres:5432/nexo',
  })
  const redis = createClient({
    socket: { host: 'redis', port: 6379, connectTimeout: 3000 },
    password: secret('redis_password'),
    disableOfflineQueue: true,
    commandOptions: { timeout: 3000 },
  })
  redis.on('error', () => {}) // O monitor registra a falha sem transmitir dados de conexão.
  // Sem Redis o serviço continua: o limite de requisições cai para a memória do processo.
  await redis.connect().catch(() => console.warn('[nexo] Redis indisponível na partida; limite em memória.'))
  const local = new Map<string, number>()
  let monitor: Awaited<ReturnType<typeof startMonitor>> | undefined
  const http = await remoteMcp(db, {
    domain,
    hostPort,
    webhook: githubWebhook(db, JSON.parse(readFileSync('/run/secrets/github_webhooks', 'utf8'))),
    ready: () => monitor?.ready() ?? false,
    async admit(address) {
      const id = createHash('sha256').update(address).digest('hex').slice(0, 24)
      const minute = Math.floor(Date.now() / 60000)
      const key = 'nexo:requests:' + id + ':' + minute
      try {
        const [count] = await redis.multi().incr(key).expire(key, 120).exec()
        return Number(count) <= 600
      } catch {
        // Política fail-open com teto local: o webhook e o MCP seguem no ar sem Redis.
        for (const k of local.keys()) if (!k.endsWith(':' + minute)) local.delete(k)
        const count = (local.get(key) ?? 0) + 1
        local.set(key, count)
        return count <= 600
      }
    },
  })
  monitor = await startMonitor(db, http.url, async () => {
    const start = performance.now()
    const pong = await redis.ping()
    const latencyMs = Math.round(performance.now() - start)
    const info = await redis.info('server')
    const age = /uptime_in_seconds:(\d+)/.exec(info)
    return { online: pong === 'PONG', latencyMs, uptimeSeconds: age ? Number(age[1]) : null }
  })
  let closing = false
  async function stop() {
    if (closing) return
    closing = true
    const timeout = setTimeout(() => process.exit(1), 8000)
    timeout.unref()
    monitor?.stop()
    await http.close()
    redis.destroy()
    await db.close()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch(() => {
  console.error('Falha ao iniciar o serviço remoto. Confira os serviços e as credenciais do Compose.')
  process.exit(1)
})
