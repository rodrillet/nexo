import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { profileDirectory } from './admin-permissions.js'
import { fail } from './management.js'

export type Recipient = { id: string; name: string; role: 'editor' | 'desktop' }
export type PendingRequest = {
  id: string
  taskId: string
  title: string
  projectId: string
  project: string
  key: string
  number: number
}
export async function desktopIdentity(pool: Pool, actor: string) {
  const dir = profileDirectory(pool)
  if (!dir) throw Error('Perfil não identificado.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'desktop-id')
  try {
    writeFileSync(file, randomUUID(), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const id = z.uuid().parse(readFileSync(file, 'utf8').trim())
  await pool.query(
    'INSERT INTO nexo_desktops(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE nexo_desktops.name<>excluded.name',
    [id, actor],
  )
  return id
}
export async function listRecipients(pool: Pool, projectId: string) {
  return (
    await pool.query<Recipient>(
      `SELECT id,name,role FROM nexo_members WHERE "projectId"=$1 AND role='editor' AND "revokedAt" IS NULL AND "expiresAt">now()
 UNION ALL SELECT id,name,'desktop' FROM nexo_desktops WHERE EXISTS (SELECT FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) ORDER BY name,id`,
      [projectId],
    )
  ).rows
}
export async function checkRecipient(
  c: PoolClient,
  projectId: string,
  target: string | null | undefined,
  request: string | null,
) {
  if (!target) return
  if (!request) fail(400, 'Informe o pedido de intervenção.')
  const active = await c.query(
    `SELECT id FROM nexo_members WHERE id=$2 AND "projectId"=$1 AND role='editor' AND "revokedAt" IS NULL AND "expiresAt">now() FOR SHARE`,
    [projectId, target],
  )
  if (!active.rowCount && !(await c.query('SELECT id FROM nexo_desktops WHERE id=$1', [target])).rowCount)
    fail(403, 'Selecione um perfil ou editor ativo deste projeto.')
}
export async function inbox(pool: Pool, desktopId: string) {
  return (
    await pool.query<PendingRequest>(
      `SELECT t."requestId" AS id,t.id AS "taskId",t."projectId",p.name AS project,p.key,t.number,t.title
 FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
 WHERE p."deletedAt" IS NULL AND NOT p.archived AND t."deletedAt" IS NULL AND t.status<>'done'
 AND t.intervention IS NOT NULL AND (t."interventionMemberId" IS NULL OR t."interventionMemberId"=$1)
 ORDER BY t."updatedAt" DESC,t.id`,
      [desktopId],
    )
  ).rows
}
