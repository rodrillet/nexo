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

export type AttentionKind = 'request' | 'handoff' | 'checks' | 'stalled' | 'review' | 'overdue'
/** Um motivo para o dono olhar uma tarefa, em qualquer projeto. `signal` muda quando o motivo muda. */
export type AttentionItem = {
  id: string
  kind: AttentionKind
  taskId: string
  projectId: string
  project: string
  key: string
  number: number
  title: string
  version: number
  assignee: string | null
  locked: boolean
  detail: string
  since: string
  signal: string
  read?: boolean
}
const entry = z.object({ until: z.iso.datetime(), signal: z.string() })
const stateSpec = z.object({
  snoozed: z.record(z.string(), entry).default({}),
  dismissed: z.record(z.string(), z.string()).default({}),
  read: z.record(z.string(), z.string()).default({}),
})
export type AttentionState = z.infer<typeof stateSpec>
const markSpec = z.object({
  id: z.string().max(80),
  action: z.enum(['read', 'unread', 'dismiss', 'snooze', 'restore']),
  until: z.iso.datetime().optional(),
})
/** O que bloqueia um agente fica na aba Prioridade e entra no contador. */
export const urgent = (kind: AttentionKind) => kind === 'request' || kind === 'handoff'

/**
 * Esconde o que foi adiado ou dispensado. Um item adiado volta na hora marcada, ou antes
 * quando o sinal muda (novo pedido, verificação do PR em outro estado, prazo alterado).
 */
export function visibleAttention(items: AttentionItem[], state: AttentionState, now = Date.now()) {
  return items.flatMap((item) => {
    const snooze = state.snoozed[item.id]
    if (snooze && snooze.signal === item.signal && Date.parse(snooze.until) > now) return []
    if (state.dismissed[item.id] === item.signal) return []
    return [{ ...item, read: state.read[item.id] === item.signal }]
  })
}
/** Aplica uma ação do dono ao estado. Nada é apagado: a tarefa não muda. */
export function markAttention(
  state: AttentionState,
  items: AttentionItem[],
  input: unknown,
  now = Date.now(),
) {
  const { id, action, until } = markSpec.parse(input)
  const item = items.find((i) => i.id === id)
  if (!item) fail(404, 'Este item já saiu da caixa de entrada.')
  // Só sobra estado de itens que ainda existem, para o arquivo não crescer.
  const live = new Set(items.map((i) => i.id))
  const keep = <T>(rows: Record<string, T>) =>
    Object.fromEntries(Object.entries(rows).filter(([key]) => live.has(key)))
  const next = { snoozed: keep(state.snoozed), dismissed: keep(state.dismissed), read: keep(state.read) }
  // Cada ação parte do item visível: adiar ou dispensar de novo substitui a marca anterior.
  delete next.snoozed[id]
  delete next.dismissed[id]
  if (action === 'read') next.read[id] = item.signal
  if (action === 'unread') delete next.read[id]
  if (action === 'dismiss') {
    if (urgent(item.kind)) fail(400, 'Pedidos que bloqueiam um agente podem ser adiados, não dispensados.')
    next.dismissed[id] = item.signal
  }
  if (action === 'snooze') {
    if (!until || Date.parse(until) <= now) fail(400, 'Escolha um horário no futuro.')
    next.snoozed[id] = { until, signal: item.signal }
  }
  return next
}
function stateFile(pool: Pool) {
  const dir = profileDirectory(pool)
  if (!dir) throw Error('Perfil não identificado.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, 'attention.json')
}
function readState(pool: Pool): AttentionState {
  try {
    return stateSpec.parse(JSON.parse(readFileSync(stateFile(pool), 'utf8')))
  } catch {
    return stateSpec.parse({})
  }
}
/** Consulta única dos itens de atenção em todos os projetos ativos deste perfil. */
export async function attentionItems(pool: Pool, desktopId: string, today: string) {
  return (
    await pool.query<AttentionItem>(
      `WITH t AS (
  SELECT t.id,t."projectId",p.name AS project,p.key,t.number,t.title,t.version,t.assignee,
    (t.locked OR p.locked) AS locked,t.status,t.intervention,t."interventionMemberId",t."requestId",
    t."handoffPending",t."handoffFrom",t."dueDate",t."updatedAt",
    EXISTS (SELECT FROM nexo_sessions s WHERE s."taskId"=t.id AND s."endedAt" IS NULL) AS live,
    greatest(t."updatedAt",(SELECT max(s."lastSeenAt") FROM nexo_sessions s WHERE s."taskId"=t.id)) AS seen
  FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
  WHERE p."deletedAt" IS NULL AND NOT p.archived AND t."deletedAt" IS NULL AND t.status<>'done'
), rows AS (
  SELECT 'request' AS kind,t.*,t.intervention AS detail,t."updatedAt" AS since,t."requestId"::text AS signal
    FROM t WHERE t.intervention IS NOT NULL AND (t."interventionMemberId" IS NULL OR t."interventionMemberId"=$1)
  UNION ALL
  SELECT 'handoff',t.*,'De '||t."handoffFrom"||' para '||coalesce(t.assignee,'alguém'),t."updatedAt",t.version::text
    FROM t WHERE t."handoffPending"
  UNION ALL
  SELECT 'checks',t.*,e.ref||' · '||e.title,coalesce(e."remoteUpdatedAt",e."createdAt"),e.url||':'||e.checks
    FROM t JOIN LATERAL (
      SELECT * FROM nexo_github_events e WHERE e."taskId"=t.id AND e.kind='pr' AND e.state='open' AND e.checks='fail'
      ORDER BY e."createdAt" DESC LIMIT 1) e ON true
  UNION ALL
  SELECT 'stalled',t.*,CASE WHEN t.live THEN 'Sem atualização' ELSE 'Sem sessão ativa' END,t.seen,'stalled'
    FROM t WHERE t.status='doing' AND t.intervention IS NULL AND NOT t."handoffPending"
      AND ((NOT t.live AND t.seen<now()-interval '30 minutes') OR t."updatedAt"<now()-interval '4 hours')
  UNION ALL
  SELECT 'review',t.*,'Em revisão, esperando você',t."updatedAt",'review:'||coalesce((
      SELECT string_agg(e.ref||coalesce(e.state,'')||coalesce(e.checks,''),',' ORDER BY e.ref)
      FROM nexo_github_events e WHERE e."taskId"=t.id AND e.kind='pr'),'')
    FROM t WHERE t.status='review' AND t.intervention IS NULL
  UNION ALL
  SELECT 'overdue',t.*,'Prazo vencido em '||to_char(t."dueDate",'DD/MM'),t."dueDate"::timestamptz,t."dueDate"::text
    FROM t WHERE t."dueDate"<$2::date
)
SELECT kind||':'||id AS id,kind,id AS "taskId","projectId",project,key,number,title,version,assignee,locked,
  detail,since,signal FROM rows ORDER BY since,id`,
      [desktopId, today],
    )
  ).rows
}
export async function attention(pool: Pool, desktopId: string, today: string) {
  return visibleAttention(await attentionItems(pool, desktopId, today), readState(pool))
}
export async function attentionMark(pool: Pool, desktopId: string, today: string, input: unknown) {
  const items = await attentionItems(pool, desktopId, today)
  const state = markAttention(readState(pool), items, input)
  writeFileSync(stateFile(pool), JSON.stringify(state), { mode: 0o600 })
  return visibleAttention(items, state)
}
