import { migrateAccess } from './access.js'
import { migrateWebhooks, startWebhooks } from './webhooks.js'
import { bindAdmin } from './admin-permissions.js'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { config } from 'dotenv'
import pg from 'pg'
import { GithubEvents } from './github-events.js'
import { Store } from './store.js'

export const home = process.env.NEXO_HOME || join(homedir(), 'Library/Application Support/Nexo')
// An MCP client may pass an unrelated repository's DATABASE_URL through its environment.
const file = join(home, 'config.env')
export type Config = {
  DATABASE_URL: string
  NEXO_SSH_HOST?: string
  NEXO_PROFILE?: string
  NEXO_LOCAL?: 'native'
}
export function readConfig(): Config | undefined {
  return process.env.NEXO_DATABASE_URL
    ? { DATABASE_URL: process.env.NEXO_DATABASE_URL, NEXO_SSH_HOST: process.env.NEXO_SSH_HOST }
    : existsSync(file)
      ? (config({ path: file, quiet: true, processEnv: {} }).parsed as Config | undefined)
      : undefined
}
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].join(':')

export async function database(dbConfig: Config | undefined = readConfig()) {
  const uri = dbConfig?.DATABASE_URL
  if (!uri) throw Error('Configure DATABASE_URL em ~/Library/Application Support/Nexo/config.env.')
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    throw Error('Endereço PostgreSQL inválido.')
  }
  const endpoint = dbConfig?.NEXO_SSH_HOST
  if (dbConfig?.NEXO_LOCAL === 'native') {
    if (endpoint || !/^postgresql:\/\/nexo_app:[a-f0-9]{64}@127\.0\.0\.1:55437\/nexo$/.test(uri))
      throw Error('Perfil local inválido. Verifique a conexão em Configurações.')
    try {
      await promisify(execFile)('/bin/bash', [join(__dirname, 'public/install-db.sh'), '--start-native'], {
        timeout: 60000,
      })
    } catch {
      throw Error('Falha ao iniciar o PostgreSQL local. Confira a versão instalada e a porta 55437.')
    }
  }
  let dir: string | undefined, ssh: ChildProcess | undefined, timer: NodeJS.Timeout | undefined
  let started: (() => void) | undefined
  let closed = false
  const options: pg.PoolConfig = {
    // O remoto atende até 64 sessões MCP; ajuste com NEXO_DB_POOL_MAX (2 a 50).
    max: Math.min(50, Math.max(2, Number(process.env.NEXO_DB_POOL_MAX) || 6)),
    application_name: 'nexo',
    connectionTimeoutMillis: 9000,
    idleTimeoutMillis: 20000,
    keepAlive: true,
    statement_timeout: 25000,
  }
  function closeTunnel() {
    closed = true
    clearTimeout(timer)
    ssh?.kill()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
  if (endpoint) {
    if (
      !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:@[a-zA-Z0-9][a-zA-Z0-9_.-]*)?$/.test(endpoint) ||
      url.hostname !== '127.0.0.1'
    )
      throw Error('Configuração SSH inválida.')
    const port = Number(url.port || 5432)
    dir = mkdtempSync('/tmp/nexo-')
    const socket = join(dir, '.s.PGSQL.' + port)
    // Only the current macOS user can access this directory. No TCP listener for the tunnel.
    const launch = () => {
      if (closed) return
      ssh = spawn(
        '/usr/bin/ssh',
        [
          '-NT',
          '-oBatchMode=yes',
          '-oExitOnForwardFailure=yes',
          '-oStreamLocalBindUnlink=yes',
          '-oConnectTimeout=8',
          '-oServerAliveInterval=12',
          '-oServerAliveCountMax=2',
          '-L',
          socket + ':127.0.0.1:' + port,
          endpoint,
        ],
        { stdio: 'ignore' },
      )
      ssh.on('error', () => {})
      ssh.once('close', () => {
        if (!closed) timer = setTimeout(launch, 2500)
      })
    }
    process.once('exit', closeTunnel)
    const cancelStartup = () => {
      closeTunnel()
      process.exit(0)
    }
    process.once('SIGTERM', cancelStartup)
    process.once('SIGINT', cancelStartup)
    const onReady = () => {
      process.off('SIGTERM', cancelStartup)
      process.off('SIGINT', cancelStartup)
    }
    started = onReady
    launch()
    for (let i = 0; i < 220 && !existsSync(socket); i++) await pause(50)
    if (!existsSync(socket)) {
      process.off('exit', closeTunnel)
      started()
      closeTunnel()
      throw Error('O túnel SSH não abriu. Verifique a rede, o alias SSH e a chave do Mac.')
    }
    Object.assign(options, {
      host: dir,
      port,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
      ssl: false,
    })
  } else options.connectionString = uri
  const pool = new pg.Pool(options)
  bindAdmin(pool, dbConfig!, home)
  pool.on('error', () => {}) // discarded idle connection, e.g. macOS sleep
  const store = new Store(pool)
  const close = async () => {
    process.off('exit', closeTunnel)
    started?.()
    closeTunnel()
    await pool.end()
  }
  try {
    await store.migrate()
    await migrateAccess(pool)
    await new GithubEvents(pool, store).migrate()
    await migrateWebhooks(pool)
  } catch (e) {
    await close()
    throw Error('Não foi possível abrir o PostgreSQL. Verifique o acesso e as permissões do banco.')
  }
  // Retenção opcional: NEXO_RETENTION_DAYS (mínimo 30) apaga atividade e sessões encerradas
  // mais antigas que isso, uma vez ao conectar e depois a cada 24 h. Sem a variável, nada é apagado.
  if (process.env.NEXO_WEBHOOKS !== 'off') startWebhooks(pool)
  const retention = Number(process.env.NEXO_RETENTION_DAYS)
  if (retention >= 30) {
    const prune = () => void store.prune({ days: retention }).catch(() => {})
    prune()
    setInterval(prune, 86400000).unref()
  }
  started?.()
  return { pool, store, close }
}
export type DB = Awaited<ReturnType<typeof database>>
