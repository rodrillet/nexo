import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Config } from './connection.js'

// O processo stdio pode sobreviver a uma troca de perfil no desktop.
const scopes = new WeakMap<Pool, string>()
export function bindAdmin(pool: Pool, cfg: Config, home: string) {
  const hash = createHash('sha256')
    .update(JSON.stringify([cfg.DATABASE_URL, cfg.NEXO_SSH_HOST || '']))
    .digest('hex')
  scopes.set(pool, join(home, 'permissions', hash))
}
const draft = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(90)
      .regex(/^[^\x00-\x1f]+$/),
    role: z.enum(['viewer', 'editor', 'agent']),
    days: z.number().int().min(1).max(365),
  })
  .strict()
const flags = z.object({ enabled: z.boolean(), invitation: draft.optional() })
function preferences(projectId: string, pool: Pool): z.infer<typeof flags> {
  const dir = scopes.get(pool)
  if (dir)
    try {
      return flags.parse(JSON.parse(readFileSync(join(dir, z.uuid().parse(projectId) + '.json'), 'utf8')))
    } catch {}
  return { enabled: false }
}
export function adminEnabled(projectId: string, pool: Pool) {
  return preferences(projectId, pool).enabled
}
function save(projectId: string, pool: Pool, data: z.infer<typeof flags>) {
  const dir = scopes.get(pool)
  if (!dir) throw Error('Conexão sem perfil.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, z.uuid().parse(projectId) + '.json')
  if (!data.enabled) {
    rmSync(path, { force: true })
    return
  }
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}
export function propose(projectId: string, pool: Pool, raw: unknown) {
  if (!adminEnabled(projectId, pool))
    throw Object.assign(Error('Administração MCP desativada.'), { status: 403 })
  save(projectId, pool, { enabled: true, invitation: draft.parse(raw) })
}
export function appPermissions(pool: Pool, raw: unknown) {
  const { projectId, enabled, dismiss } = z
    .object({ projectId: z.uuid(), enabled: z.boolean().optional(), dismiss: z.boolean().optional() })
    .strict()
    .parse(raw)
  const prev = preferences(projectId, pool)
  if (enabled !== undefined || dismiss) save(projectId, pool, { enabled: enabled ?? prev.enabled })
  return preferences(projectId, pool)
}
export function profileDirectory(pool: Pool) {
  return scopes.get(pool)
}
