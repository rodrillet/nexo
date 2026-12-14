import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { DB } from './connection.js'

/** Convites válidos em cache por token (ver authenticateMcp). Revogar limpa o cache deste processo. */
export const accessCache = new Map<string, { at: number; access: import('./access.js').Access }>()
const projection = 'id,"projectId",name,role,"expiresAt","revokedAt"'
export const deny = (): never => {
  throw Object.assign(Error('Acesso negado para esta identidade ou projeto.'), { status: 400 })
}
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const scoped = z.object({ projectId: z.uuid() })
export async function manageAccess(db: Pick<DB, 'pool'>, op: string, raw: unknown) {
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
 SELECT "projectId",id,name,role,'invite','ok' FROM m RETURNING "memberId",pg_notify('nexo_change',"projectId"::text)`,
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
 SELECT "projectId",id,name,role,'revoke','ok' FROM m RETURNING pg_notify('nexo_change',"projectId"::text)`,
      [projectId, id],
    )
    if (!r.rowCount) return deny()
    accessCache.clear()
    return { ok: true }
  }
  return deny()
}
