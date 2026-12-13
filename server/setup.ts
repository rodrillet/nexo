import { createHash, randomUUID } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  existsSync,
  renameSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parse } from 'dotenv'
import { z } from 'zod'
import { database, home, type Config } from './connection.js'

const dir = join(home, 'profiles')
const file = join(home, 'config.env')
const id = (cfg: Config) =>
  createHash('sha256')
    .update((cfg.NEXO_SSH_HOST || '') + cfg.DATABASE_URL)
    .digest('hex')
    .slice(0, 20)
const alias = z.string().regex(/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,250}$/)
const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
type ManagedConfig = Config & { NEXO_REMOTE_URL?: string }
function remoteUrl(cfg: ManagedConfig) {
  const value = cfg.NEXO_REMOTE_URL
  if (value === 'http://127.0.0.1:47832/mcp') return value
  const host = /^https:\/\/([^/]+)\/mcp$/.exec(value || '')?.[1]
  if (host && domain.safeParse(host).success) return value
}
const input = z
  .object({
    mode: z.enum(['ssh', 'direct', 'docker', 'native', 'vps', 'saved']),
    name: z
      .string()
      .trim()
      .max(60)
      .regex(/^[\p{L}\p{N} ._-]*$/u)
      .optional(),
    saved: z
      .string()
      .regex(/^[a-f0-9]{20}$/)
      .optional(),
    host: z.string().trim().optional(),
    port: z.number().int().min(1).max(65535).optional(),
    user: z.string().trim().min(1).max(100).optional(),
    db: z.string().trim().min(1).max(100).optional(),
    password: z.string().max(2048).optional(),
    ssh: alias.optional(),
    domain: domain.optional(),
    tls: z.boolean().optional(),
    bootstrap: z.boolean().optional(),
    save: z.boolean().optional(),
  })
  .strict()
function describe(cfg?: ManagedConfig) {
  if (!cfg?.DATABASE_URL) return null
  try {
    const url = new URL(cfg.DATABASE_URL)
    return {
      id: id(cfg),
      name:
        cfg.NEXO_PROFILE || cfg.NEXO_SSH_HOST || (cfg.NEXO_LOCAL === 'native' ? 'Neste Mac' : url.hostname),
      ssh: cfg.NEXO_SSH_HOST || '',
      host: url.hostname,
      db: decodeURIComponent(url.pathname.slice(1)),
      port: url.port || '5432',
      remoteUrl: remoteUrl(cfg),
    }
  } catch {
    return null
  }
}
export function profiles(dbConfig: Config | undefined) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^[a-f0-9]{20}\.env$/.test(f)) : []
  const active = describe(dbConfig)
  return {
    active,
    managed: !!process.env.NEXO_DATABASE_URL,
    available: files
      .map((f) => describe(parse(readFileSync(join(dir, f))) as Config))
      .filter((p) => p && p.id !== active?.id),
  }
}
function reject(message: string): never {
  throw Object.assign(new Error(message), { status: 400 })
}
function atomic(path: string, text: string) {
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
  renameSync(temp, path)
}
let working = false
export async function configure(raw: unknown) {
  if (working) return reject('Já existe um teste de conexão em andamento.')
  if (process.env.NEXO_DATABASE_URL) return reject('Conexão definida por variável de ambiente.')
  const data = input.parse(raw)
  working = true
  try {
    let cfg: ManagedConfig
    if (data.mode === 'saved') {
      if (!data.saved) return reject('Selecione uma conexão salva.')
      cfg = parse(readFileSync(join(dir, data.saved + '.env'))) as Config
    } else if (data.mode === 'vps' || data.mode === 'docker' || data.mode === 'native') {
      if (!data.save) return reject('Selecione Instalar para continuar.')
      if (data.mode === 'vps' && !data.ssh) return reject('Informe o alias SSH.')
      const temp = mkdtempSync(join(tmpdir(), 'nexo-setup-'))
      try {
        const vps = data.mode === 'vps'
        const native = data.mode === 'native'
        await promisify(execFile)(
          '/bin/bash',
          [
            join(__dirname, vps ? 'public/install-vps.sh' : 'public/install-db.sh'),
            vps ? data.ssh! : native ? '--native' : '--local',
            ...(native && data.bootstrap ? ['--install-postgres'] : []),
            ...(vps && data.bootstrap ? ['--install-docker'] : []),
            ...(vps && data.domain ? ['--domain', data.domain] : []),
          ],
          {
            env: { ...process.env, NEXO_HOME: temp },
            timeout: vps || native ? 900000 : 300000,
            maxBuffer: 8 * 1024 * 1024,
          },
        )
        cfg = parse(readFileSync(join(temp, 'config.env'))) as Config
      } catch {
        if (data.mode === 'native')
          return reject(
            'Confira se o PostgreSQL 15 a 18 está instalado e a porta 55437 está livre. Se necessário, instale com Homebrew ou escolha Docker.',
          )
        return reject(
          data.mode === 'vps'
            ? 'Falha ao instalar na VPS. Confira o SSH, o Docker Compose e as portas 55439 e 47832. Use install-vps.sh no Terminal para ver o diagnóstico.'
            : 'Não foi possível instalar. Confira o Docker e a porta 55438. Tente pelo Terminal para ver o diagnóstico.',
        )
      } finally {
        rmSync(temp, { recursive: true, force: true })
      }
    } else {
      const host = data.mode === 'ssh' ? '127.0.0.1' : data.host
      if (
        !host ||
        !/^[a-z0-9][a-z0-9_.-]*$/i.test(host) ||
        !data.user ||
        !data.db ||
        (data.mode === 'ssh' && !data.ssh)
      )
        return reject('Preencha endereço, usuário e banco.')
      const url = new URL(
        'postgresql://' + host + ':' + (data.port || 5432) + '/' + encodeURIComponent(data.db),
      )
      url.username = encodeURIComponent(data.user)
      url.password = encodeURIComponent(data.password || '')
      if (data.mode === 'direct') url.searchParams.set('sslmode', data.tls ? 'verify-full' : 'disable')
      cfg = { DATABASE_URL: url.href, NEXO_SSH_HOST: data.mode === 'ssh' ? data.ssh : '' }
    }
    if (data.name) cfg.NEXO_PROFILE = data.name
    let probe
    try {
      probe = await database(cfg)
    } catch {
      return reject(
        'Falha ao conectar. Confira credenciais, rede, SSH e permissão de criar as tabelas do Nexo.',
      )
    }
    await probe.close()
    if (data.save) {
      mkdirSync(dir, { mode: 0o700, recursive: true })
      if (existsSync(file)) {
        const old = readFileSync(file, 'utf8')
        atomic(join(dir, id(parse(old) as Config) + '.env'), old)
      }
      const fresh =
        'DATABASE_URL=' +
        cfg.DATABASE_URL +
        '\nNEXO_SSH_HOST=' +
        (cfg.NEXO_SSH_HOST || '') +
        '\nNEXO_PROFILE=' +
        (cfg.NEXO_PROFILE || '') +
        '\n' +
        (cfg.NEXO_LOCAL === 'native' ? 'NEXO_LOCAL=native\n' : '') +
        (remoteUrl(cfg) ? 'NEXO_REMOTE_URL=' + remoteUrl(cfg) + '\n' : '')
      atomic(file, fresh)
      const pref = join(home, 'preferences.json')
      if (existsSync(pref)) {
        try {
          const x = JSON.parse(readFileSync(pref, 'utf8'))
          delete x.last
          delete x.hidden
          atomic(pref, JSON.stringify(x))
        } catch {}
      }
    }
    return { ok: true }
  } finally {
    working = false
  }
}
