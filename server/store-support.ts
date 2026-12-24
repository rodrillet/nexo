// Apoio do Store: identidade MCP, autorização, travas e registro de atividade.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { adminEnabled } from './admin-permissions.js'
import { fail, eligible, laneOrder } from './management.js'
import {
  providers,
  type Agent,
  type Session,
  type Provider,
  type Activity,
  type Note,
  type Project,
  type MemoryIndex,
  type Rule,
  type Stage,
  type Task,
} from './types.js'

import { busy, githubKey } from './store-schemas.js'

export const activeSql = (alias: 's' | 'x') =>
  `${alias}."endedAt" IS NULL AND ${alias}."lastSeenAt" > statement_timestamp() - interval '75 seconds'`
export const sessionActive = activeSql('s')
export const sessionJson = `to_jsonb(s) || jsonb_build_object('active',${sessionActive})`
export type ClientIdentity = {
  processId: string
  client: string
  externalId: string | null
  environment?: string | null
  provider?: string | null
  operation?: string
  actor?: string
  authenticated?: boolean
  model?: string
}
export const mcp = new AsyncLocalStorage<ClientIdentity>()
export function canAdmin(projectId: string, pool: Pool) {
  const client = mcp.getStore()
  return !client || (!client.authenticated && adminEnabled(projectId, pool))
}
export function requireAccepted(task: Task) {
  if (task.handoffPending && mcp.getStore())
    fail(409, 'Aceite a transferência com accept_handoff antes de editar.')
}
export function mcpActor(actor: string) {
  const identity = mcp.getStore()
  if (!identity || identity.authenticated || actor !== 'Você') return actor
  const provider = providerFor(identity.client)
  return provider === 'Outro' ? identity.client : provider
}
export function providerFor(name: string): Provider {
  // O CLI se identifica por antigravity-client. O modelo declarado pode ser Gemini ou Claude.
  if (/^(?:google[ ._-]+)?(?:antigravity|agy)(?:$|[ ./_-])/i.test(name)) return 'Antigravity'
  return providers.find((p) => p !== 'Antigravity' && name.toLowerCase().includes(p.toLowerCase())) ?? 'Outro'
}
export async function rememberAgent(
  c: PoolClient,
  projectId: string,
  name: string,
  provider: Provider,
  explicit = false,
) {
  // Invited agents already have a provider selected by the owner. Client
  // metadata must never change that registration, even on an open board.
  if (mcp.getStore()?.authenticated) return
  await c.query(
    `INSERT INTO nexo_agents ("projectId",name,provider) VALUES ($1,$2,$3)
    ON CONFLICT ("projectId",name) DO UPDATE SET provider=excluded.provider
    WHERE nexo_agents.provider='Outro' AND excluded.provider<>'Outro'
      AND ($4 OR NOT EXISTS (SELECT 1 FROM nexo_projects p WHERE p.id=$1
        AND (cardinality(p."allowedAgents")>0 OR cardinality(p."allowedProviders")>0)))`,
    [projectId, name, provider, explicit],
  )
}

export function restricted(p: Project) {
  return !!(p.allowedAgents.length || p.allowedProviders.length)
}
export async function authorize(c: PoolClient, p: Project, name: string | undefined, client?: string) {
  if (!restricted(p)) return
  if (p.allowedAgents.length && (!name || !p.allowedAgents.includes(name)))
    fail(403, 'Agente não autorizado no projeto.')
  const provider = client ? providerFor(client) : undefined
  if (provider && p.allowedProviders.length && !p.allowedProviders.includes(provider))
    fail(403, 'Provedor não autorizado no projeto.')
  if (!name) return
  const { rows } = await c.query<{ provider: string }>(
    `SELECT provider FROM nexo_agents WHERE "projectId"=$1 AND name=$2`,
    [p.id, name],
  )
  const saved = rows[0]?.provider
  if (!saved && (!client || p.allowedAgents.length)) fail(403, 'Cadastre o agente no projeto primeiro.')
  if (
    saved &&
    ((provider && provider !== saved) || (p.allowedProviders.length && !p.allowedProviders.includes(saved)))
  ) {
    fail(403, 'O provedor do agente não é permitido neste projeto.')
  }
}
export async function checkBoard(
  c: PoolClient,
  p: Project,
  ref: object,
  options: { trash?: boolean; unlock?: boolean } = {},
) {
  if (!!p.deletedAt !== !!options.trash) fail(409, 'O projeto não está disponível nesta área.')
  if (p.locked && !options.unlock)
    fail(409, p.archived ? 'O projeto está arquivado.' : 'O projeto está bloqueado.')
  const identity = mcp.getStore()
  if (!identity || !restricted(p)) return
  const args = ref as { actor?: string; agent?: string; author?: string; taskId?: string }
  let name = identity.actor ?? args.agent ?? args.author ?? args.actor
  if (!identity.authenticated && (!name || name === 'Você') && args.taskId) {
    name = (
      await c.query(
        `SELECT agent FROM nexo_sessions s WHERE "taskId"=$1 AND "processId"=$2 AND ${sessionActive}`,
        [args.taskId, identity.processId],
      )
    ).rows[0]?.agent
  }
  await authorize(
    c,
    p,
    !identity.authenticated && name === 'Você' ? undefined : name,
    identity.authenticated ? undefined : identity.client,
  )
}

// Called with the project locked. The HTTP gate supplies the authenticated
// actor, but only this transaction knows the current owner and intervention.
export function checkInvitedAgent(
  actor: string,
  current?: Task,
  changes?: Partial<Pick<Task, 'assignee' | 'intervention' | 'interventionMemberId'>>,
) {
  const identity = mcp.getStore()
  if (!identity?.authenticated) return
  if (actor !== identity.actor) fail(403, 'O agente não corresponde ao convite.')
  if (current?.assignee && current.assignee !== actor) fail(403, 'A tarefa pertence a outro agente.')
  if (changes?.assignee && changes.assignee !== actor)
    fail(403, 'O convite não permite atribuir tarefas a outro agente.')
  if (
    current?.intervention &&
    ((changes?.interventionMemberId !== undefined &&
      changes.interventionMemberId !== current.interventionMemberId) ||
      (changes?.intervention != null && changes.intervention !== current.intervention))
  )
    fail(403, 'Uma intervenção pendente deve ser revista pela pessoa responsável.')
  if (current?.intervention && changes?.intervention === null)
    fail(403, 'O convite não permite resolver uma intervenção.')
}

export async function lockIntegrations(c: PoolClient, id: string) {
  if (!(await one<{ ok: boolean }>(c, `SELECT pg_try_advisory_xact_lock(${githubKey}) AS ok`, [id])).ok)
    fail(409, busy)
}
export async function requireLease(c: PoolClient, id: string) {
  const identity = mcp.getStore()
  if (!identity) return
  const foreign = await c.query(
    `SELECT 1 FROM nexo_sessions s WHERE "taskId"=$1 AND "processId"<>$2 AND ${sessionActive}`,
    [id, identity.processId],
  )
  if (foreign.rowCount) fail(409, 'Outra sessão está executando a tarefa.')
}

export async function one<T extends QueryResultRow>(
  c: PoolClient,
  sql: string,
  args: unknown[] = [],
): Promise<T> {
  const { rows } = await c.query<T>(sql, args)
  return rows[0] ?? fail(404, 'Registro não encontrado.')
}

// The project row is the sole write lock for this board. Take it before
// reading versions or positions, including on the MCP claim path.
export async function lockProject(
  c: PoolClient,
  ref: { projectId: string } | { taskId: string } | { noteId: string },
  options: { trash?: boolean; unlock?: boolean } = {},
): Promise<Project> {
  const lookup =
    'projectId' in ref
      ? '$1'
      : 'taskId' in ref
        ? '(SELECT "projectId" FROM nexo_tasks WHERE id=$1)'
        : '(SELECT "projectId" FROM nexo_tasks JOIN nexo_notes ON nexo_tasks.id="taskId" WHERE nexo_notes.id=$1)'
  const id = 'projectId' in ref ? ref.projectId : 'taskId' in ref ? ref.taskId : ref.noteId
  const p = (
    await one<{ p: Project }>(
      c,
      `SELECT to_jsonb(p) AS p FROM nexo_projects p WHERE id=${lookup} FOR UPDATE`,
      [id],
    )
  ).p
  await checkBoard(c, p, ref, options)
  return p
}

export async function requestSummary(c: PoolClient, request: Task) {
  if (!request.intervention) return null
  const id = request.interventionMemberId
  if (!id) return 'Pedido geral'
  const result = await c.query(
    'SELECT name FROM nexo_desktops WHERE id=$1 UNION ALL SELECT name FROM nexo_members WHERE id=$1 AND "projectId"=$2',
    [id, request.projectId],
  )
  return 'Destinatário · ' + (result.rows[0]?.name || 'Perfil indisponível') + ' · ' + id.slice(0, 8)
}

export async function record(
  c: PoolClient,
  projectId: string,
  actor: string,
  action: string,
  taskId: string | null = null,
  previous: string | null = null,
  sessionId: string | null = null,
  event: Pick<
    Activity,
    'eventKind' | 'fromAgent' | 'toAgent' | 'changes' | 'summary' | 'fromStatus' | 'toStatus'
  > = {},
) {
  const identity = mcp.getStore()
  const model = identity?.operation?.startsWith('github_') ? null : identity?.model
  await c.query(
    `WITH reported AS (
    UPDATE nexo_sessions SET model=$10 WHERE id=$6 AND $10::text IS NOT NULL AND model IS DISTINCT FROM $10
  ), event AS (
    INSERT INTO nexo_activity ("projectId","taskId",actor,action,"sessionId","eventKind","fromAgent","toAgent",model,changes,summary,"fromStatus","toStatus")
    VALUES ($1,$2,$3,$4,$6,$7,$8,$9,COALESCE($10,(SELECT model FROM nexo_sessions WHERE id=$6)),$11,$12,$13,$14)
    RETURNING id
  ), archive AS (
    INSERT INTO nexo_handoffs ("activityId",body) SELECT id,$5 FROM event WHERE NULLIF($5::text,'') IS NOT NULL
  ) SELECT pg_notify('nexo_change',$1::uuid::text)`,
    [
      projectId,
      taskId,
      actor,
      action,
      previous,
      sessionId,
      event.eventKind,
      event.fromAgent,
      event.toAgent,
      model,
      event.changes ?? [],
      event.summary,
      event.fromStatus ?? null,
      event.toStatus ?? null,
    ],
  )
}

export function checkGithub(project: Project, task: Pick<Task, 'githubIssue' | 'githubHash'>) {
  if (task.githubIssue && !project.repo) fail(400, 'Conecte um repositório antes de vincular uma issue.')
  if (task.githubHash && !task.githubIssue) fail(400, 'O hash exige uma issue vinculada.')
}

export type QueueItem = Pick<
  Task,
  | 'id'
  | 'number'
  | 'title'
  | 'status'
  | 'assignee'
  | 'priority'
  | 'version'
  | 'position'
  | 'columnId'
  | 'locked'
  | 'intervention'
  | 'interventionMemberId'
  | 'dependsOn'
  | 'handoffFrom'
  | 'handoffPending'
>
export const nextEligible = `
  FROM nexo_tasks t
  WHERE "projectId"=$1 AND t."deletedAt" IS NULL AND ${eligible} AND ((status='doing' AND assignee=$2)
    OR (status='todo' AND (assignee IS NULL OR assignee=$2)))
  ORDER BY (status='doing') DESC,"handoffPending",(priority='urgent') DESC,${laneOrder('$1')},position LIMIT 1`
export type Brief = {
  task:
    | (Pick<
        Task,
        | 'id'
        | 'version'
        | 'title'
        | 'status'
        | 'assignee'
        | 'handoffFrom'
        | 'handoffPending'
        | 'intervention'
        | 'interventionMemberId'
        | 'locked'
      > & {
        key: string
        context: string
        truncated: boolean
        stepsDone: number
        stepsTotal: number
        nextStep: string | null
        activeAgent: string | null
      })
    | null
  projectLocked: boolean
  /** Outras tarefas deste agente em andamento ou revisão: termine ou libere antes de assumir mais. */
  pending: {
    key: string
    title: string
    status: Stage
    stepsDone: number
    stepsTotal: number
    nextStep: string | null
  }[]
  /** Tarefas paradas do projeto: sem sessão viva, sem atualização ou esquecidas em revisão. */
  stalled: {
    key: string
    title: string
    assignee: string | null
    reason: 'no_session' | 'idle' | 'review_idle'
    idleHours: number
  }[]
  rules: Pick<Rule, 'id' | 'body'>[]
  /** Índice das memórias mais recentes; o texto vem de read_memory. */
  memories: MemoryIndex
  nextAction: 'claim_next' | 'accept_handoff' | 'get_task' | null
}
export type Context = {
  project: Pick<Project, 'id' | 'key' | 'name' | 'repo' | 'locked' | 'description' | 'columns'>
  current: Task | null
  next: Task | null
  notes: Note[]
  queue: QueueItem[]
  queueTotal: number
  activity: Pick<
    Activity,
    'id' | 'taskId' | 'actor' | 'action' | 'sessionId' | 'eventKind' | 'fromStatus' | 'toStatus' | 'createdAt'
  >[]
  agents: Agent[]
  sessions: Session[]
  rules: Pick<Rule, 'id' | 'body' | 'author' | 'createdAt'>[]
  memories: MemoryIndex
}
export type Metrics = {
  total: number
  totalSteps: number
  doneSteps: number
  activeSessions: number
  agents: number
  byStatus: Record<Stage, number>
  byPriority: Record<Task['priority'], number>
  completionRate: number
  overdue: number
  completedLast7Days: number
  /** Média e mediana do tempo em andamento e revisão até concluir, em horas, sobre cycleSample tarefas. */
  averageCycleHours: number | null
  medianCycleHours: number | null
  cycleSample: number
  /** Da criação à conclusão, em horas. */
  averageLeadHours: number | null
  /** Total de reaberturas de tarefas concluídas. */
  reopened: number
  /** Janela, em dias, de daily e completedInWindow. */
  days: number
  completedInWindow: number
  byColumn: Record<string, number>
  /** Concluídas com etapas abertas: legado anterior à verificação do checklist. */
  doneWithOpenSteps: number
  daily: { date: string; completed: number; created: number }[]
  /** Média de horas em revisão por passagem, a partir das transições registradas. */
  averageReviewHours: number | null
  /** Abertas que esperam dependências não concluídas. */
  blocked: number
  /** Concluídas sem nunca terem passado por andamento ou revisão: ficam fora do ciclo. */
  doneWithoutStart: number
  /** Horas de execução por agente na janela. Sessões sem duração (criar, comentar) não contam. */
  agentHours: { agent: string; tasks: number; sessions: number; hours: number; costUsd: number | null }[]
  /** Execuções da janela por app de origem e por modelo declarado (null quando não informado). */
  byOrigin: { origin: string; tasks: number; sessions: number; hours: number }[]
  byModel: { model: string | null; tasks: number; sessions: number; hours: number }[]
  /** Execuções da janela e quantas informaram tokens e custo. */
  usageCoverage: { sessions: number; withUsage: number }
  /** Média de horas por tarefa em cada etapa, pelas passagens encerradas de sample tarefas. */
  stageHours: { todo: number | null; doing: number | null; review: number | null; sample: number }
  /** Voltas para andamento depois de revisão ou conclusão, na janela. */
  rework: { returns: number; tasks: number }
  /** Transferências na janela e espera média até o aceite, em horas. */
  transfers: { handoffs: number; returns: number; acceptHours: number | null }
  byAssignee: { assignee: string | null; total: number; done: number }[]
  /** Tokens e custo estimado das execuções da janela que informaram uso, por provedor e modelo. */
  usage: (UsageCount & { provider: string; model: string; tasks: number })[]
  /** As dez tarefas de maior custo estimado na janela. */
  usageByTask: (UsageCount & { taskId: string; number: number; title: string })[]
}
type UsageCount = {
  sessions: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number | null
}
