import { checkRecipient } from './attention.js'
import { applyMigration } from './migrations.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { adminEnabled } from './admin-permissions.js'
import { schema } from './schema.js'
import {
  boardFields,
  taskOptions,
  fail,
  checkVersion,
  checkDependencies,
  disallowReferences,
  destination,
  eligible,
  columnOrder,
  requireEditable,
  timerTotal,
  endWork,
  remapColumns,
} from './management.js'
import {
  stages,
  defaultColumns,
  type Trash,
  providers,
  type Agent,
  type Session,
  type Provider,
  type Activity,
  type AddNote,
  type CreateProject,
  type CreateTask,
  type Note,
  type Project,
  type Snapshot,
  type Stage,
  type Storage,
  type DetailPage,
  type DetailCursor,
  type Task,
  type UpdateProject,
  type UpdateTask,
} from './types.js'

const uuid = z.uuid().toLowerCase()
const positive = z.number().int().positive().safe()
const person = z.string().trim().min(1).max(120)
const actor = person.default('Você')
const prose = z.string().max(131072)
const body = prose.refine((value) => value.trim().length > 0, 'Escreva uma mensagem.')
const projectFields = z.object({
  ...boardFields,
  name: z.string().trim().min(1).max(120),
  description: prose,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  repo: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+\/[a-z0-9._-]+$/i)
    .refine((s) => !['.', '..'].includes(s.split('/')[1]))
    .nullable(),
  actor,
})
const newProject = projectFields.extend({
  pauseOnReview: boardFields.pauseOnReview.default(false),
  columns: boardFields.columns.default(defaultColumns),
  allowedAgents: boardFields.allowedAgents.default([]),
  allowedProviders: boardFields.allowedProviders.default([]),
  labelColors: boardFields.labelColors.default({}),
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,8}$/),
  description: prose.default(''),
  color: projectFields.shape.color.default('#6366f1'),
  repo: projectFields.shape.repo.default(null),
})
const projectPatch = projectFields.partial().extend({
  projectId: uuid,
  actor,
  version: positive.optional(),
  locked: z.boolean().optional(),
  archived: z.boolean().optional(),
})
const taskFields = z.object({
  ...taskOptions,
  color: projectFields.shape.color.nullable(),
  steps: z.array(z.object({ title: z.string().trim().min(1).max(512), done: z.boolean() }).strict()).max(200),
  title: z.string().trim().min(1).max(512),
  description: prose,
  status: z.enum(stages),
  priority: z.enum(['urgent', 'high', 'medium', 'low']),
  labels: z
    .array(z.string().trim().min(1).max(64))
    .max(50)
    .transform((v) => [...new Set(v)]),
  assignee: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .transform((v) => v || null),
  dueDate: z.iso.date().nullable(),
  handoff: prose,
  githubHash: z.string().max(128).nullable(),
  githubIssue: positive.max(2147483647).nullable(),
  actor,
})
const newTask = taskFields.extend({
  columnId: taskOptions.columnId.default(null),
  dependsOn: taskOptions.dependsOn.default([]),
  intervention: taskOptions.intervention.default(null),
  interventionMemberId: taskOptions.interventionMemberId.default(null),
  color: taskFields.shape.color.default(null),
  steps: taskFields.shape.steps.default([]),
  projectId: uuid,
  description: prose.default(''),
  status: taskFields.shape.status.default('todo'),
  priority: taskFields.shape.priority.default('medium'),
  labels: taskFields.shape.labels.default([]),
  assignee: taskFields.shape.assignee.default(null),
  dueDate: taskFields.shape.dueDate.default(null),
  handoff: prose.default(''),
  githubHash: taskFields.shape.githubHash.default(null),
  githubIssue: taskFields.shape.githubIssue.default(null),
})
const taskPatch = taskFields.partial().extend({
  taskId: uuid,
  version: positive,
  beforeId: uuid.nullable().optional(),
  locked: z.boolean().optional(),
  actor,
})
const newNote = z.object({
  taskId: uuid,
  author: person,
  body,
  kind: z.enum(['analysis', 'comment']).default('comment'),
  githubCommentId: positive.nullable().default(null),
})
const busy = 'Já há uma sincronização em andamento. Tente novamente em instantes.'
const githubKey = "hashtextextended('nexo:github:' || $1::uuid::text, 0)"
const taskJson = "to_jsonb(t)-'laneKey'"
// Teto das listas devolvidas ao MCP. O restante é lido com task_page.
const detailLimit = 30
const queueLimit = 100
type TrashAction = 'trash' | 'restore' | 'purge'
type Change = { version: number; actor?: string; confirm?: boolean }
const change = { version: positive, actor, confirm: z.boolean().optional() }
const taskChange = z.object({ taskId: uuid, ...change })
const projectChange = z.object({ projectId: uuid, ...change })
const activeSql = (alias: 's' | 'x') =>
  `${alias}."endedAt" IS NULL AND ${alias}."lastSeenAt" > statement_timestamp() - interval '75 seconds'`
const sessionActive = activeSql('s')
const sessionJson = `to_jsonb(s) || jsonb_build_object('active',${sessionActive})`
type ClientIdentity = {
  processId: string
  client: string
  externalId: string | null
  operation?: string
  actor?: string
  authenticated?: boolean
  model?: string
}
const mcp = new AsyncLocalStorage<ClientIdentity>()
function canAdmin(projectId: string, pool: Pool) {
  const client = mcp.getStore()
  return !client || (!client.authenticated && adminEnabled(projectId, pool))
}
function requireAccepted(task: Task) {
  if (task.handoffPending && mcp.getStore())
    fail(409, 'Aceite a transferência com accept_handoff antes de editar.')
}
const receive = z.object({ taskId: uuid, version: positive, agent: person })
const transfer = receive.extend({ actor, toAgent: person, handoff: z.string().trim().min(1).max(4000) })
const briefInput = z.object({ projectId: uuid, agent: person, taskId: uuid.optional() })
function mcpActor(actor: string) {
  const identity = mcp.getStore()
  if (!identity || identity.authenticated || actor !== 'Você') return actor
  const provider = providerFor(identity.client)
  return provider === 'Outro' ? identity.client : provider
}
function providerFor(name: string): Provider {
  // O CLI se identifica por antigravity-client. O modelo declarado pode ser Gemini ou Claude.
  if (/^(?:google[ ._-]+)?(?:antigravity|agy)(?:$|[ ./_-])/i.test(name)) return 'Antigravity'
  return providers.find((p) => p !== 'Antigravity' && name.toLowerCase().includes(p.toLowerCase())) ?? 'Outro'
}
async function rememberAgent(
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

function restricted(p: Project) {
  return !!(p.allowedAgents.length || p.allowedProviders.length)
}
async function authorize(c: PoolClient, p: Project, name: string | undefined, client?: string) {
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
async function checkBoard(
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
function checkInvitedAgent(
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

async function lockIntegrations(c: PoolClient, id: string) {
  if (!(await one<{ ok: boolean }>(c, `SELECT pg_try_advisory_xact_lock(${githubKey}) AS ok`, [id])).ok)
    fail(409, busy)
}
async function requireLease(c: PoolClient, id: string) {
  const identity = mcp.getStore()
  if (!identity) return
  const foreign = await c.query(
    `SELECT 1 FROM nexo_sessions s WHERE "taskId"=$1 AND "processId"<>$2 AND ${sessionActive}`,
    [id, identity.processId],
  )
  if (foreign.rowCount) fail(409, 'Outra sessão está executando a tarefa.')
}

function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    fail(400, 'Valor inválido em ' + (issue.path.join('.') || 'dados') + '.')
  }
  return parsed.data
}

async function one<T extends QueryResultRow>(c: PoolClient, sql: string, args: unknown[] = []): Promise<T> {
  const { rows } = await c.query<T>(sql, args)
  return rows[0] ?? fail(404, 'Registro não encontrado.')
}

// The project row is the sole write lock for this board. Take it before
// reading versions or positions, including on the MCP claim path.
async function lockProject(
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

async function requestSummary(c: PoolClient, request: Task) {
  if (!request.intervention) return null
  const id = request.interventionMemberId
  if (!id) return 'Pedido geral'
  const result = await c.query(
    'SELECT name FROM nexo_desktops WHERE id=$1 UNION ALL SELECT name FROM nexo_members WHERE id=$1 AND "projectId"=$2',
    [id, request.projectId],
  )
  return 'Destinatário · ' + (result.rows[0]?.name || 'Perfil indisponível') + ' · ' + id.slice(0, 8)
}

async function record(
  c: PoolClient,
  projectId: string,
  actor: string,
  action: string,
  taskId: string | null = null,
  previous: string | null = null,
  sessionId: string | null = null,
  event: Pick<Activity, 'eventKind' | 'fromAgent' | 'toAgent' | 'changes' | 'summary'> = {},
) {
  const identity = mcp.getStore()
  const model = identity?.operation?.startsWith('github_') ? null : identity?.model
  await c.query(
    `WITH reported AS (
    UPDATE nexo_sessions SET model=$10 WHERE id=$6 AND $10::text IS NOT NULL AND model IS DISTINCT FROM $10
  ), event AS (
    INSERT INTO nexo_activity ("projectId","taskId",actor,action,"sessionId","eventKind","fromAgent","toAgent",model,changes,summary)
    VALUES ($1,$2,$3,$4,$6,$7,$8,$9,COALESCE($10,(SELECT model FROM nexo_sessions WHERE id=$6)),$11,$12)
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
    ],
  )
}

function checkGithub(project: Project, task: Pick<Task, 'githubIssue' | 'githubHash'>) {
  if (task.githubIssue && !project.repo) fail(400, 'Conecte um repositório antes de vincular uma issue.')
  if (task.githubHash && !task.githubIssue) fail(400, 'O hash exige uma issue vinculada.')
}

type QueueItem = Pick<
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
const nextEligible = `
  FROM nexo_tasks t
  WHERE "projectId"=$1 AND t."deletedAt" IS NULL AND ${eligible} AND ((status='doing' AND assignee=$2)
    OR (status='todo' AND (assignee IS NULL OR assignee=$2)))
  ORDER BY (status='doing') DESC,"handoffPending",${columnOrder},position LIMIT 1`
type Brief = {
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
  nextAction: 'claim_next' | 'accept_handoff' | 'get_task' | null
}
type Context = {
  project: Project
  current: Task | null
  next: Task | null
  notes: Note[]
  queue: QueueItem[]
  queueTotal: number
  activity: Activity[]
  agents: Agent[]
  sessions: Session[]
}
type Metrics = {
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
  averageCycleHours: number | null
  daily: { date: string; completed: number }[]
  byAssignee: { assignee: string | null; total: number; done: number }[]
}

const uniqueMessages: [RegExp, string][] = [
  [/^nexo_projects_key_key$/, 'Já existe um projeto com essa sigla.'],
  [/github|^nexo_github/i, 'Esta issue ou comentário já está vinculado.'],
  [/^nexo_agents_/, 'Já existe um agente com esse nome neste projeto.'],
  [/^nexo_running_task$/, 'A tarefa já está em execução em outra sessão.'],
]
/** Traduz uma violação de unicidade do PostgreSQL pelo nome da restrição. */
export function uniqueMessage(constraint: string) {
  return (
    uniqueMessages.find(([pattern]) => pattern.test(constraint))?.[1] ??
    'Outra alteração chegou antes. Releia e tente novamente.'
  )
}

export class Store implements Storage {
  constructor(readonly pool: Pool) {}

  private async transaction<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect()
    let discard = false
    try {
      await c.query('BEGIN')
      const result = await work(c)
      await c.query('COMMIT')
      return result
    } catch (e) {
      try {
        await c.query('ROLLBACK')
      } catch {
        discard = true
      }
      if (e && typeof e === 'object' && 'code' in e) {
        if (e.code === '23505') {
          fail(409, uniqueMessage('constraint' in e ? String(e.constraint) : ''))
        }
        if (['23514', '22008', '22007', '22021'].includes(String(e.code))) fail(400, 'Dados inválidos.')
      }
      throw e
    } finally {
      c.release(discard)
    }
  }

  async migrate() {
    await applyMigration(this.pool, '001-core', schema)
  }

  // Scope the caller to one request, including concurrent Streamable HTTP
  // clients sharing the same Store and pool. Never accept a local process ID
  // from a tool argument.
  currentActor(): string {
    return mcp.getStore()?.client ?? 'Você'
  }

  asClient<T>(identity: ClientIdentity, run: () => Promise<T>): Promise<T> {
    const value = parse(
      z.object({
        processId: uuid,
        client: person,
        operation: z.string().optional(),
        actor: person.optional(),
        authenticated: z.boolean().optional(),
        model: person.regex(/^[^\x00-\x1f\x7f]+$/).optional(),
        externalId: z.string().trim().min(1).max(256).nullable(),
      }),
      identity,
    )
    return mcp.run(value, run)
  }

  async createAgent(input: { projectId: string; name: string; provider: string }): Promise<Agent> {
    const { projectId, name, provider } = parse(
      z.object({ projectId: uuid, name: person, provider: z.enum(providers) }),
      input,
    )
    return this.transaction(async (c) => {
      const p = await lockProject(c, { projectId })
      if (mcp.getStore() && restricted(p)) fail(403, 'O cadastro de agentes requer o proprietário.')
      const { rows } = await c.query<Agent>(`SELECT * FROM nexo_agents WHERE "projectId"=$1 AND name=$2`, [
        projectId,
        name,
      ])
      if (rows[0]?.provider === provider) return rows[0]
      if (rows[0] && rows[0].provider !== 'Outro')
        fail(409, 'O nome já está vinculado a outro provedor neste projeto.')
      await rememberAgent(c, projectId, name, provider, true)
      const a = await one<Agent>(c, `SELECT * FROM nexo_agents WHERE "projectId"=$1 AND name=$2`, [
        projectId,
        name,
      ])
      await record(
        c,
        projectId,
        mcp.getStore()?.client ?? 'Você',
        'cadastrou o agente ' + name + ' (' + provider + ')',
      )
      return a
    })
  }

  async listAgents(input: { projectId: string }): Promise<Agent[]> {
    const { projectId } = parse(z.object({ projectId: uuid }), input)
    return (
      await this.pool.query<Agent>(
        'SELECT * FROM nexo_agents WHERE "projectId"=$1 AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) ORDER BY name',
        [projectId],
      )
    ).rows
  }

  async listSessions(input: { projectId: string; taskId?: string }): Promise<Session[]> {
    const { projectId, taskId } = parse(z.object({ projectId: uuid, taskId: uuid.optional() }), input)
    const { rows } = await this.pool.query<{ session: Session }>(
      `SELECT ${sessionJson} AS session FROM nexo_sessions s
      JOIN nexo_tasks t ON s."taskId"=t.id WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) AND ($2::uuid IS NULL OR t.id=$2)
      ORDER BY s."lastSeenAt" DESC`,
      [projectId, taskId],
    )
    return rows.map((r) => r.session)
  }

  async heartbeat(processId: string) {
    // An expired or superseded connection can never silently regain ownership.
    await this.pool.query(
      `UPDATE nexo_sessions s SET "lastSeenAt"=clock_timestamp()
      WHERE "processId"=$1 AND ${sessionActive}`,
      [processId],
    )
  }

  async endSessions(processId: string, taskId?: string) {
    const { rowCount } = await this.pool.query(
      `WITH closed AS (
      UPDATE nexo_sessions s SET
        "endedAt"=LEAST(statement_timestamp(),s."lastSeenAt"+interval '75 seconds'),
        "lastSeenAt"=CASE WHEN ${sessionActive} THEN statement_timestamp() ELSE s."lastSeenAt" END
      WHERE "processId"=$1 AND ($2::uuid IS NULL OR "taskId"=$2) AND "endedAt" IS NULL
      RETURNING "taskId"
    ) SELECT pg_notify('nexo_change',t."projectId"::text) FROM closed JOIN nexo_tasks t ON t.id=closed."taskId"`,
      [processId, taskId],
    )
    return rowCount ?? 0
  }

  async releaseSession(input: { taskId: string }) {
    const { taskId } = parse(z.object({ taskId: uuid }), input)
    const client = mcp.getStore() ?? fail(400, 'A liberação exige a própria conexão MCP.')
    return this.transaction(async (c) => {
      const p = await lockProject(c, { taskId })
      const { rows } = await c.query<{ id: string; agent: string; number: number }>(
        `UPDATE nexo_sessions s SET "endedAt"=statement_timestamp(),"lastSeenAt"=statement_timestamp(),
          "externalId"=COALESCE("externalId",$3)
         FROM nexo_tasks t WHERE t.id=s."taskId" AND s."taskId"=$1 AND s."processId"=$2 AND ${sessionActive}
         RETURNING s.id,s.agent,t.number`,
        [taskId, client.processId, client.externalId],
      )
      const session = rows[0] ?? fail(409, 'A tarefa não está em execução nesta conexão.')
      checkInvitedAgent(session.agent)
      await record(
        c,
        p.id,
        session.agent,
        'liberou a sessão de ' + p.key + '-' + session.number,
        taskId,
        null,
        session.id,
        { eventKind: 'release' },
      )
      return { released: true }
    })
  }

  // Called only with the project's write lock. Task changes and session
  // transitions either commit together or roll back together.
  private async track(
    c: PoolClient,
    task: Task,
    actor: string,
    operation: 'create' | 'claim' | 'edit' | 'note',
    old?: Task,
    replaceSessionId?: string,
  ) {
    const caller = mcp.getStore()
    const identity = caller?.operation?.startsWith('github_') ? undefined : caller
    const { projectId, id: taskId } = task
    if (
      task.assignee &&
      (operation === 'create' ||
        operation === 'claim' ||
        (operation === 'edit' && old?.assignee !== task.assignee))
    ) {
      await rememberAgent(c, projectId, task.assignee, providerFor(task.assignee))
    }
    if (!identity) {
      if (replaceSessionId) fail(400, 'A transferência exige uma conexão MCP.')
      if (
        operation === 'edit' &&
        old &&
        (task.status !== 'doing' || old.assignee !== task.assignee || task.intervention)
      ) {
        await c.query(
          `UPDATE nexo_sessions SET "endedAt"=LEAST(clock_timestamp(),"lastSeenAt"+interval '75 seconds')
          WHERE "taskId"=$1 AND "endedAt" IS NULL`,
          [taskId],
        )
      }
      if (operation === 'claim' && task.lastAgent !== actor) {
        task.lastAgent = actor
        await c.query('UPDATE nexo_tasks SET "lastAgent"=$2 WHERE id=$1', [taskId, actor])
      }
      return { actor, sessionId: null }
    }

    const { processId, client, externalId } = identity
    const { rows } = await c.query<{ session: Session }>(
      `SELECT ${sessionJson} AS session FROM nexo_sessions s
      WHERE "taskId"=$1 AND "endedAt" IS NULL FOR UPDATE`,
      [taskId],
    )
    const current = rows[0]?.session
    const own = current?.active && current.processId === processId
    const provider = providerFor(client)
    if (!identity.authenticated && actor === 'Você') {
      actor = own ? current.agent : mcpActor(actor)
    }
    if (replaceSessionId && (!current?.active || current.id !== replaceSessionId)) {
      fail(409, 'A sessão mudou. Consulte list_sessions antes de transferir.')
    }
    if (current?.active && !own && !replaceSessionId && operation !== 'note') {
      fail(
        409,
        'Outra sessão está executando a tarefa. Use list_sessions antes de solicitar uma transferência.',
      )
    }
    if (own && operation !== 'note' && actor !== current.agent && operation === 'edit') {
      fail(409, 'O autor não corresponde ao agente desta sessão.')
    }
    const running = task.status === 'doing' && !task.intervention && task.assignee === actor
    let sessionId: string
    if (own && actor === current.agent) {
      sessionId = current.id
      await c.query(
        `UPDATE nexo_sessions SET "lastSeenAt"=statement_timestamp(),
        "externalId"=COALESCE("externalId",$2),
        "endedAt"=CASE WHEN $3::boolean THEN NULL ELSE statement_timestamp() END WHERE id=$1`,
        [sessionId, externalId, running || operation === 'note'],
      )
    } else {
      if (current && operation !== 'note') {
        await c.query(
          `UPDATE nexo_sessions SET "endedAt"=LEAST(clock_timestamp(),"lastSeenAt"+interval '75 seconds')
          WHERE id=$1`,
          [current.id],
        )
      }
      await rememberAgent(c, projectId, actor, provider)
      sessionId = (
        await one<{ id: string }>(
          c,
          `INSERT INTO nexo_sessions
        ("processId","taskId",agent,client,"externalId",model,"startedAt","lastSeenAt","endedAt")
        VALUES ($1,$2,$3,$4,$5,$7,statement_timestamp(),statement_timestamp(),
          CASE WHEN $6::boolean THEN NULL ELSE statement_timestamp() END) RETURNING id`,
          [processId, taskId, actor, client, externalId, running && operation !== 'note', identity.model],
        )
      ).id
    }
    const created = operation === 'create'
    const started =
      task.startedAt && !old?.startedAt && (created || operation === 'edit' || operation === 'claim')
    if (created || started) {
      if (created) {
        task.createdSessionId = sessionId
        task.createdBy = actor
      }
      if (started) task.startedSessionId = sessionId
      await c.query(
        `UPDATE nexo_tasks SET "createdSessionId"=$2,"startedSessionId"=$3,"createdBy"=$4 WHERE id=$1`,
        [taskId, task.createdSessionId, task.startedSessionId, task.createdBy],
      )
    }
    if (task.lastAgent !== actor) {
      task.lastAgent = actor
      await c.query('UPDATE nexo_tasks SET "lastAgent"=$2 WHERE id=$1', [taskId, actor])
    }
    return { actor, sessionId }
  }

  // A session advisory lock spans GitHub requests without keeping a database
  // transaction open. Reserve at least one pool slot for reads and writes.
  private githubSessions = 0
  async withGithubLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    parse(uuid, projectId)
    if (this.githubSessions >= Math.min(2, this.pool.options.max - 1)) fail(409, busy)
    this.githubSessions++
    let c: PoolClient | undefined
    let lockHeld = false
    let lost = false
    const disconnected = () => {
      lost = true
    }
    try {
      c = await this.pool.connect()
      c.on('error', disconnected)
      const { ok } = await one<{ ok: boolean }>(c, `SELECT pg_try_advisory_lock(${githubKey}) AS ok`, [
        projectId,
      ])
      if (!ok) fail(409, busy)
      lockHeld = true
      const { p } = await one<{ p: Project }>(c, 'SELECT to_jsonb(p) AS p FROM nexo_projects p WHERE id=$1', [
        projectId,
      ])
      await checkBoard(c, p, { projectId })
      const result = await fn()
      if (lost) fail(409, 'A conexão caiu durante a sincronização. Confira as alterações antes de repetir.')
      return result
    } finally {
      if (c) {
        if (lockHeld && !lost) {
          try {
            await c.query(`SELECT pg_advisory_unlock(${githubKey})`, [projectId])
          } catch {
            lost = true
          }
        }
        c.off('error', disconnected)
        c.release(lost)
      }
      this.githubSessions--
    }
  }

  snapshot(): Promise<Snapshot> {
    return this.readBoard(false)
  }

  board(projectId?: string): Promise<Snapshot> {
    return this.readBoard(true, projectId)
  }

  boardSummary(projectId?: string): Promise<Snapshot> {
    return this.readBoard(true, projectId, true)
  }

  private async readBoard(single: boolean, projectId?: string, summary = false): Promise<Snapshot> {
    // One statement gives every list the same MVCC snapshot, even over SSH.
    const id = parse(uuid.optional(), projectId)
    const { rows } = await this.pool.query<Snapshot>(
      `
      WITH boards AS (
        SELECT id ${summary ? `,ARRAY(SELECT col->>'id' FROM jsonb_array_elements(columns) col) AS lanes` : ''}
        FROM nexo_projects WHERE "deletedAt" IS NULL AND ($1::uuid IS NULL OR id=$1)
        ORDER BY "createdAt",id LIMIT $2
      )
      SELECT
        COALESCE((SELECT json_agg(p ORDER BY p."createdAt",p.id) FROM nexo_projects p WHERE p."deletedAt" IS NULL),'[]') AS projects,
        COALESCE((SELECT json_agg(a ORDER BY a.name) FROM nexo_agents a WHERE a."projectId" IN (SELECT id FROM boards)),'[]') AS agents,
        COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC)
          FROM nexo_sessions s JOIN nexo_tasks t ON t.id=s."taskId" WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards) ${summary ? ' AND ' + sessionActive : ''}),'[]') AS sessions,
        ${
          summary
            ? `
        COALESCE((SELECT json_agg(t ORDER BY array_position(b.lanes,t."laneKey"),t.position)
          FROM nexo_tasks t JOIN boards b ON b.id=t."projectId" WHERE t."deletedAt" IS NULL),'[]') AS tasks,
        '[]'::json AS notes,
        COALESCE((SELECT json_object_agg(id,n) FROM (
          SELECT t.id,count(*)::int AS n FROM nexo_tasks t JOIN nexo_notes n ON n."taskId"=t.id
          WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)
          GROUP BY t.id) counts),'{}') AS "noteCounts",`
            : `
        COALESCE((SELECT json_agg(${taskJson} ORDER BY t."projectId",${columnOrder},t.position)
          FROM nexo_tasks t WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)),'[]') AS tasks,
        COALESCE((SELECT json_agg(n ORDER BY n."createdAt")
          FROM nexo_notes n JOIN nexo_tasks t ON n."taskId"=t.id
          WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)),'[]') AS notes,`
        }
        COALESCE((SELECT json_agg(a ORDER BY a."createdAt" DESC,a.id DESC) FROM boards b
          CROSS JOIN LATERAL (SELECT * FROM nexo_activity WHERE "projectId"=b.id ORDER BY "createdAt" DESC,id DESC LIMIT 100) a),'[]') AS activity
      WHERE $1::uuid IS NULL OR EXISTS(SELECT 1 FROM boards)
    `,
      [id, single ? 1 : null],
    )
    const snapshot = rows[0] ?? fail(404, 'Projeto não encontrado.')
    if (summary) for (const task of snapshot.tasks) delete (task as Task & { laneKey?: string }).laneKey
    return snapshot
  }

  // O cursor conserva os microssegundos do PostgreSQL, inclusive em empates.
  async detailPage(input: unknown): Promise<DetailPage> {
    const { taskId, tab, cursor, limit } = parse(
      z
        .object({
          taskId: uuid,
          tab: z.enum(['notes', 'sessions', 'history']),
          cursor: z.object({ at: z.iso.datetime({ offset: true }), id: uuid }).nullish(),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .strict(),
      input,
    )
    const history = tab === 'history',
      runs = tab === 'sessions'
    const source = history ? 'nexo_activity' : runs ? 'nexo_sessions' : 'nexo_notes'
    const date = runs ? 'x."startedAt"' : 'x."createdAt"'
    const page = await this.pool.query<{
      item: DetailPage['items'][number]
      linked: Session | null
      position: DetailCursor
    }>(
      `
      SELECT ${history ? `to_jsonb(x)||jsonb_build_object('previousHandoff',h.body)` : runs ? `to_jsonb(x)||jsonb_build_object('active',${activeSql('x')})` : 'to_jsonb(x)'} AS item,
      ${history ? `CASE WHEN s.id IS NOT NULL THEN ${sessionJson} END` : 'NULL'} AS linked,
      json_build_object('at',${date},'id',x.id) AS position
      FROM ${source} x
      ${history ? 'LEFT JOIN nexo_handoffs h ON h."activityId"=x.id LEFT JOIN nexo_sessions s ON s.id=x."sessionId"' : ''}
      WHERE x."taskId"=$1 AND EXISTS(SELECT 1 FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
      WHERE t.id=$1 AND t."deletedAt" IS NULL AND p."deletedAt" IS NULL)
      ${cursor ? `AND (${date},x.id)<($3::timestamptz,$4::uuid)` : ''}
      ORDER BY ${date} DESC,x.id DESC LIMIT $2`,
      [taskId, limit + 1, ...(cursor ? [cursor.at, cursor.id] : [])],
    )
    const rows = page.rows.slice(0, limit)
    return {
      items: rows.map((r) => r.item),
      sessions: [
        ...new Map(rows.flatMap((r) => (r.linked ? [[r.linked.id, r.linked] as const] : []))).values(),
      ],
      next: page.rows.length > limit ? rows[limit - 1].position : null,
    }
  }

  async listProjects(): Promise<Project[]> {
    const { rows } = await this.pool.query<{ project: Project }>(
      'SELECT to_jsonb(p) AS project FROM nexo_projects p WHERE "deletedAt" IS NULL ORDER BY "createdAt",id',
    )
    return rows.map((r) => r.project)
  }

  async listTasks(input: {
    projectId: string
    status?: Stage
    assignee?: string
    needsIntervention?: boolean
  }): Promise<(QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent'>)[]> {
    const { projectId, status, assignee, needsIntervention } = parse(
      z.object({
        projectId: uuid,
        status: z.enum(stages).optional(),
        assignee: person.optional(),
        needsIntervention: z.boolean().optional(),
      }),
      input,
    )
    const { rows } = await this.pool.query<
      QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent'>
    >(
      `
      SELECT id,number,title,status,position,assignee,priority,version,to_char("dueDate",'YYYY-MM-DD') AS "dueDate"
      ,"columnId",intervention,"interventionMemberId",locked,"dependsOn","handoffFrom","handoffPending","lastAgent",to_jsonb("timerStartedAt") AS "timerStartedAt","elapsedSeconds"
      FROM nexo_tasks t WHERE "projectId"=$1 AND "deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)
      AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR assignee=$3)
      AND ($4::boolean IS NULL OR (intervention IS NOT NULL)=$4)
      ORDER BY ${columnOrder},position`,
      [projectId, status, assignee, needsIntervention],
    )
    return rows
  }

  async getTask(input: { taskId: string }) {
    const { taskId } = parse(z.object({ taskId: uuid }), input)
    const { rows } = await this.pool.query<{
      task: Task
      notes: Note[]
      activity: Activity[]
      sessions: Session[]
      totals: { notes: number; activity: number; sessions: number }
    }>(
      `
      SELECT ${taskJson} AS task,
        COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC) FROM (SELECT * FROM nexo_sessions
          WHERE "taskId"=$1 ORDER BY "lastSeenAt" DESC LIMIT ${detailLimit}) s),'[]') AS sessions,
        COALESCE((SELECT json_agg(n ORDER BY n."createdAt") FROM (SELECT * FROM nexo_notes WHERE "taskId"=$1
          ORDER BY "createdAt" DESC LIMIT ${detailLimit}) n),'[]') AS notes,
        COALESCE((SELECT json_agg(to_jsonb(a) || jsonb_build_object('previousHandoff',h.body) ORDER BY a."createdAt" DESC)
          FROM (SELECT * FROM nexo_activity WHERE "taskId"=$1 ORDER BY "createdAt" DESC LIMIT ${detailLimit}) a
          LEFT JOIN nexo_handoffs h ON h."activityId"=a.id),'[]') AS activity,
        json_build_object(
          'notes',(SELECT count(*) FROM nexo_notes WHERE "taskId"=$1),
          'activity',(SELECT count(*) FROM nexo_activity WHERE "taskId"=$1),
          'sessions',(SELECT count(*) FROM nexo_sessions WHERE "taskId"=$1)) AS totals
      FROM nexo_tasks t WHERE t.id=$1 AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects p WHERE p.id=t."projectId" AND p."deletedAt" IS NULL)`,
      [taskId],
    )
    return rows[0] ?? fail(404, 'Tarefa não encontrada.')
  }

  async createProject(input: CreateProject) {
    const p = parse(newProject, input)
    if (mcp.getStore() && (p.allowedAgents.length || p.allowedProviders.length))
      fail(403, 'O proprietário controla as permissões no aplicativo.')
    return this.transaction(async (c) => {
      const { project } = await one<{ project: Project }>(
        c,
        `INSERT INTO nexo_projects AS p
        (key,name,description,color,repo,columns,"allowedAgents","allowedProviders","labelColors","pauseOnReview")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING to_jsonb(p) AS project`,
        [
          p.key,
          p.name,
          p.description,
          p.color,
          p.repo,
          JSON.stringify(p.columns),
          p.allowedAgents,
          p.allowedProviders,
          JSON.stringify(p.labelColors),
          p.pauseOnReview,
        ],
      )
      await record(c, project.id, mcpActor(p.actor), 'criou o projeto ' + project.name)
      return project
    })
  }

  async updateProject(input: UpdateProject) {
    const data = parse(projectPatch, input)
    return this.transaction(async (c) => {
      const policy = data.allowedAgents !== undefined || data.allowedProviders !== undefined
      const stateChange = data.archived !== undefined || data.locked !== undefined
      if ((policy || stateChange) && !canAdmin(data.projectId, this.pool))
        fail(403, 'O proprietário controla bloqueios e permissões no aplicativo.')
      const field = data.archived !== undefined ? 'archived' : 'locked'
      if (stateChange && Object.keys(data).some((k) => !['projectId', 'version', field, 'actor'].includes(k)))
        fail(400, 'Altere o bloqueio ou arquivamento separadamente.')
      const old = await lockProject(c, data, { unlock: data.locked === false || data.archived === false })
      if (
        data.version !== undefined ||
        data.columns ||
        data.labelColors ||
        data.pauseOnReview !== undefined ||
        policy ||
        stateChange
      )
        checkVersion(old.version, data.version)
      if (old.archived && data.locked === false) fail(409, 'Desarquive o projeto para voltar a editá-lo.')
      if (!old.archived && data.archived === false) fail(409, 'O projeto não está arquivado.')
      const p = { ...old, ...data, locked: data.archived ?? data.locked ?? old.locked }
      if (stateChange || policy) await lockIntegrations(c, p.id)
      if (policy && p.allowedAgents.length) {
        const selected = await c.query(
          `SELECT provider FROM nexo_agents WHERE "projectId"=$1 AND name=ANY($2::text[])`,
          [p.id, p.allowedAgents],
        )
        if (
          selected.rowCount !== p.allowedAgents.length ||
          (p.allowedProviders.length && selected.rows.some((a) => !p.allowedProviders.includes(a.provider)))
        ) {
          fail(400, 'Escolha agentes cadastrados de provedores permitidos.')
        }
      }
      if (
        p.locked ||
        (policy &&
          (JSON.stringify(p.allowedAgents) !== JSON.stringify(old.allowedAgents) ||
            JSON.stringify(p.allowedProviders) !== JSON.stringify(old.allowedProviders)))
      )
        await endWork(c, p.id)
      if (data.columns) await remapColumns(c, old, p)
      if (p.repo !== old.repo) {
        const { ok, linked } = await one<{ ok: boolean; linked: boolean }>(
          c,
          `
          SELECT pg_try_advisory_xact_lock(${githubKey}) AS ok,
          EXISTS(SELECT 1 FROM nexo_tasks WHERE "projectId"=$1 AND "githubIssue" IS NOT NULL) AS linked`,
          [old.id],
        )
        if (!ok) fail(409, busy)
        if (linked)
          fail(409, 'Há issues vinculadas a este repositório. Crie outro projeto para trocar o repositório.')
      }
      const { project } = await one<{ project: Project }>(
        c,
        `UPDATE nexo_projects p
        SET name=$2,description=$3,color=$4,repo=$5,"updatedAt"=clock_timestamp(),version=version+1,
          columns=$6,"allowedAgents"=$7,"allowedProviders"=$8,"labelColors"=$9,locked=$10,archived=$11,"pauseOnReview"=$12 WHERE id=$1
        RETURNING to_jsonb(p) AS project`,
        [
          old.id,
          p.name,
          p.description,
          p.color,
          p.repo,
          JSON.stringify(p.columns),
          p.allowedAgents,
          p.allowedProviders,
          JSON.stringify(p.labelColors),
          p.locked,
          p.archived,
          p.pauseOnReview,
        ],
      )
      const action =
        data.archived !== undefined
          ? p.archived
            ? 'arquivou o projeto '
            : 'desarquivou o projeto '
          : data.locked !== undefined
            ? p.locked
              ? 'bloqueou o projeto '
              : 'desbloqueou o projeto '
            : policy
              ? 'alterou as permissões de '
              : data.columns
                ? 'atualizou as etapas de '
                : 'atualizou o projeto '
      await record(c, old.id, mcpActor(data.actor), action + project.name)
      return project
    })
  }

  async listTrash(input: { projectId?: string } = {}): Promise<Trash> {
    const { projectId } = parse(z.object({ projectId: uuid.optional() }), input)
    const { rows } = await this.pool.query<Trash>(
      `
      SELECT COALESCE((SELECT json_agg(p ORDER BY p."deletedAt" DESC) FROM nexo_projects p
        WHERE p."deletedAt" IS NOT NULL AND ($1::uuid IS NULL OR p.id=$1)),'[]') AS projects,
        COALESCE((SELECT json_agg(${taskJson} ORDER BY t."deletedAt" DESC) FROM nexo_tasks t
          JOIN nexo_projects p ON t."projectId"=p.id WHERE p."deletedAt" IS NULL AND t."deletedAt" IS NOT NULL
          AND ($1::uuid IS NULL OR p.id=$1)),'[]') AS tasks`,
      [projectId],
    )
    return rows[0]
  }

  async manageProject(action: TrashAction, input: Change & { projectId: string }) {
    const x = parse(projectChange, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, x, { trash: action !== 'trash' })
      checkVersion(p.version, x.version)
      await lockIntegrations(c, p.id)
      if (action === 'trash') {
        const active = await c.query(
          `SELECT 1 FROM nexo_tasks t WHERE t."projectId"=$1 AND
          (t.locked OR ($2::uuid IS NOT NULL AND EXISTS (SELECT FROM nexo_sessions s
             WHERE s."taskId"=t.id AND s."processId"<>$2 AND ${sessionActive}))) LIMIT 1`,
          [p.id, mcp.getStore()?.processId],
        )
        if (active.rowCount) fail(409, 'O projeto contém tarefas bloqueadas ou em execução por outra sessão.')
        await endWork(c, p.id)
      }
      if (action === 'purge') {
        if (x.confirm !== true) fail(400, 'Confirme a exclusão definitiva.')
        await c.query('DELETE FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NOT NULL', [p.id])
        await c.query("SELECT pg_notify('nexo_change',$1)", [p.id])
        return { id: p.id, purged: true }
      }
      const { project } = await one<{ project: Project }>(
        c,
        `UPDATE nexo_projects p SET
        "deletedAt"=CASE WHEN $2 THEN statement_timestamp() END,
        "updatedAt"=statement_timestamp(),version=version+1 WHERE id=$1 RETURNING to_jsonb(p) AS project`,
        [p.id, action === 'trash'],
      )
      await record(
        c,
        p.id,
        mcpActor(x.actor),
        action === 'trash' ? 'moveu ' + p.name + ' para a lixeira' : 'restaurou o projeto ' + p.name,
      )
      return project
    })
  }

  async manageTask(action: TrashAction, input: Change & { taskId: string }) {
    const x = parse(taskChange, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, x)
      await lockIntegrations(c, p.id)
      const { old } = await one<{ old: Task }>(c, `SELECT ${taskJson} AS old FROM nexo_tasks t WHERE id=$1`, [
        x.taskId,
      ])
      checkVersion(old.version, x.version)
      if (!!old.deletedAt !== (action !== 'trash')) fail(409, 'Confira se a tarefa está na lixeira.')
      if (old.locked) fail(409, 'A tarefa está bloqueada.')
      await requireLease(c, old.id)
      const key = p.key + '-' + old.number
      if (action === 'purge') {
        if (x.confirm !== true) fail(400, 'Confirme a exclusão definitiva.')
        await disallowReferences(c, old.id)
        await c.query(
          `INSERT INTO nexo_task_sequences("projectId",last_number) VALUES($1,$2)
          ON CONFLICT ("projectId") DO UPDATE SET last_number=greatest(nexo_task_sequences.last_number,excluded.last_number)`,
          [p.id, old.number],
        )
        await c.query('DELETE FROM nexo_tasks WHERE id=$1 AND "deletedAt" IS NOT NULL', [old.id])
        await record(c, p.id, mcpActor(x.actor), 'excluiu definitivamente ' + key)
        return { id: old.id, purged: true }
      }
      let pos = old.position
      const lane = old.columnId || old.status
      if (action === 'trash') {
        await disallowReferences(c, old.id)
        await endWork(c, p.id, old.id)
        await c.query(
          `UPDATE nexo_tasks SET position=position-1 WHERE "projectId"=$1 AND "laneKey"=$2 AND position>$3`,
          [p.id, lane, pos],
        )
      } else {
        await checkDependencies(c, p, old, old.id)
        if (old.assignee) await authorize(c, p, old.assignee)
        const { n } = await one<{ n: number }>(
          c,
          `SELECT count(*)::int AS n FROM nexo_tasks WHERE "projectId"=$1 AND "laneKey"=$2`,
          [p.id, lane],
        )
        pos = Math.min(pos, n)
        await c.query(
          `UPDATE nexo_tasks SET position=position+1 WHERE "projectId"=$1 AND "laneKey"=$2 AND position>=$3`,
          [p.id, lane, pos],
        )
      }
      const { task } = await one<{ task: Task }>(
        c,
        `UPDATE nexo_tasks t SET "deletedAt"=CASE WHEN $2 THEN statement_timestamp() END,
        position=$3,"updatedAt"=statement_timestamp(),version=$4::int+1 WHERE id=$1 RETURNING ${taskJson} AS task`,
        [old.id, action === 'trash', pos, old.version],
      )
      await record(
        c,
        p.id,
        mcpActor(x.actor),
        action === 'trash' ? 'moveu ' + key + ' para a lixeira' : 'restaurou ' + key,
        old.id,
      )
      return task
    })
  }

  async changeTimer(action: 'start' | 'stop', input: Change & { taskId: string }) {
    const x = parse(taskChange, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, x)
      const { old, ready } = await one<{ old: Task; ready: boolean }>(
        c,
        `SELECT ${taskJson} AS old,(${eligible}) AS ready FROM nexo_tasks t WHERE id=$1`,
        [x.taskId],
      )
      checkInvitedAgent(x.actor, old)
      requireEditable(old)
      requireAccepted(old)
      checkVersion(old.version, x.version)
      await requireLease(c, old.id)
      const start = action === 'start'
      if (start && (!ready || old.status === 'done'))
        fail(409, 'Resolva as pendências e use uma tarefa aberta.')
      if (start === !!old.timerStartedAt)
        fail(409, start ? 'O cronômetro já está em execução.' : 'O cronômetro está parado.')
      const identity = mcp.getStore()
      let author = mcpActor(x.actor)
      const live =
        identity &&
        (
          await c.query(
            `SELECT s.id,s.agent FROM nexo_sessions s
        WHERE "taskId"=$1 AND "processId"=$2 AND ${sessionActive}`,
            [old.id, identity.processId],
          )
        ).rows[0]
      if (live) author = live.agent
      const { task } = await one<{ task: Task }>(
        c,
        `UPDATE nexo_tasks t SET
        "elapsedSeconds"=${timerTotal},"timerStartedAt"=CASE WHEN $2 THEN statement_timestamp() END,
        "lastAgent"=COALESCE($3,"lastAgent"),"updatedAt"=statement_timestamp(),version=version+1
        WHERE id=$1 RETURNING ${taskJson} AS task`,
        [old.id, start, identity ? author : null],
      )
      await record(
        c,
        p.id,
        author,
        (start ? 'iniciou o cronômetro de ' : 'pausou o cronômetro de ') + p.key + '-' + old.number,
        old.id,
        null,
        live?.id,
        { eventKind: 'timer', changes: ['timerStartedAt', 'elapsedSeconds'] },
      )
      return task
    })
  }

  async createTask(input: CreateTask, creationId?: string) {
    const t = parse(newTask, input)
    return this.transaction(async (c) => {
      const project = await lockProject(c, t)
      const column = destination(project, input)
      t.status = column.status
      t.columnId = column.id
      if (mcp.getStore() && t.status === 'doing' && input.assignee === undefined)
        t.assignee = mcpActor(t.actor)
      checkInvitedAgent(t.actor, undefined, t)
      await checkRecipient(c, project.id, t.interventionMemberId, t.intervention)
      if (t.assignee) await authorize(c, project, t.assignee)
      if (t.status === 'done' && t.intervention)
        fail(409, 'Resolva o pedido de intervenção antes de concluir.')
      await checkDependencies(c, project, t)
      checkGithub(project, t)
      const { task } = await one<{ task: Task }>(
        c,
        `WITH seq AS (
          INSERT INTO nexo_task_sequences("projectId",last_number)
          VALUES($1,(SELECT COALESCE(max(number),0)+1 FROM nexo_tasks WHERE "projectId"=$1))
          ON CONFLICT ("projectId") DO UPDATE SET last_number=greatest(nexo_task_sequences.last_number+1,excluded.last_number)
          RETURNING last_number
        ) INSERT INTO nexo_tasks AS t
        ("projectId",number,title,description,status,priority,labels,assignee,position,handoff,
         "dueDate","githubIssue","githubHash","startedAt","completedAt",color,steps,"createdBy","columnId","dependsOn",intervention,"interventionMemberId",id)
        VALUES ($1,
          (SELECT last_number FROM seq),
          $2,$3,$4,$5,$6,$7,
          (SELECT count(*) FROM nexo_tasks WHERE "projectId"=$1 AND "laneKey"=$15),
          $8,$9,$10,$11,
          CASE WHEN $4 IN ('doing','review') THEN clock_timestamp() END,
          CASE WHEN $4='done' THEN clock_timestamp() END,$12,$13,$14,$15,$16,$17,$18,coalesce($19::uuid,gen_random_uuid()))
        RETURNING ${taskJson} AS task`,
        [
          t.projectId,
          t.title,
          t.description,
          t.status,
          t.priority,
          t.labels,
          t.assignee,
          t.handoff,
          t.dueDate,
          t.githubIssue,
          t.githubHash,
          t.color,
          JSON.stringify(t.steps),
          t.actor,
          t.columnId,
          t.dependsOn,
          t.intervention,
          t.interventionMemberId,
          creationId ?? null,
        ],
      )
      const trace = await this.track(c, task, t.actor, 'create')
      await record(
        c,
        t.projectId,
        trace.actor,
        'criou ' + project.key + '-' + task.number,
        task.id,
        null,
        trace.sessionId,
        { eventKind: 'create', toAgent: task.assignee, summary: await requestSummary(c, task) },
      )
      return task
    })
  }

  async resolveRequest(input: unknown, member: { id: string; name: string; projectId: string }) {
    const data = parse(z.object({ taskId: uuid, version: positive }).strict(), input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, data)
      if (p.id !== member.projectId) fail(403, 'Projeto inválido.')
      const { old } = await one<{ old: Task }>(c, `SELECT ${taskJson} AS old FROM nexo_tasks t WHERE id=$1`, [
        data.taskId,
      ])
      requireEditable(old)
      const access = await c.query(
        `SELECT id FROM nexo_members WHERE id=$1 AND "projectId"=$2 AND role='editor' AND "revokedAt" IS NULL AND "expiresAt">now() FOR SHARE`,
        [member.id, p.id],
      )
      if (!access.rowCount || !old.intervention || old.interventionMemberId !== member.id)
        fail(403, 'Somente o destinatário pode resolver este pedido.')
      return this.edit(c, p, old, { ...data, intervention: null, actor: member.name })
    })
  }

  async updateTask(input: UpdateTask) {
    const data = parse(taskPatch, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, data)
      const { old } = await one<{ old: Task }>(c, `SELECT ${taskJson} AS old FROM nexo_tasks t WHERE id=$1`, [
        data.taskId,
      ])
      checkInvitedAgent(data.actor, old, data)
      requireEditable(old, data.locked === false)
      if (data.locked !== undefined) {
        if (!canAdmin(p.id, this.pool)) fail(403, 'O proprietário controla bloqueios no aplicativo.')
        if (Object.keys(data).some((k) => !['taskId', 'version', 'locked', 'actor'].includes(k)))
          fail(400, 'Altere o bloqueio separadamente.')
        checkVersion(old.version, data.version)
        await lockIntegrations(c, p.id)
        if (data.locked) await endWork(c, p.id, old.id)
        const { task } = await one<{ task: Task }>(
          c,
          `UPDATE nexo_tasks t SET locked=$2,version=$3::int+1,"updatedAt"=statement_timestamp()
          WHERE id=$1 RETURNING ${taskJson} AS task`,
          [old.id, data.locked, old.version],
        )
        await record(
          c,
          p.id,
          mcpActor(data.actor),
          (data.locked ? 'bloqueou ' : 'desbloqueou ') + p.key + '-' + task.number,
          task.id,
          null,
          null,
          { eventKind: 'update', changes: ['locked'] },
        )
        return task
      }
      requireAccepted(old)
      return this.edit(c, p, old, data)
    })
  }

  private async edit(
    c: PoolClient,
    p: Project,
    old: Task,
    data: z.output<typeof taskPatch>,
    claim = false,
    replaceSessionId?: string,
  ) {
    if (old.version !== data.version) fail(409, 'A tarefa mudou. Releia a versão atual antes de salvar.')
    const t = { ...old, ...data }
    if (!t.intervention) {
      if (data.interventionMemberId) fail(400, 'Informe o pedido de intervenção.')
      t.interventionMemberId = null
    }
    if (t.interventionMemberId !== old.interventionMemberId || t.intervention !== old.intervention)
      await checkRecipient(c, p.id, t.interventionMemberId, t.intervention)
    const column = destination(p, data, old)
    t.status = column.status
    t.columnId = column.id
    if (
      mcp.getStore() &&
      t.status === 'doing' &&
      !old.assignee &&
      data.assignee === undefined &&
      old.status !== 'doing'
    ) {
      t.assignee = mcpActor(t.actor)
    }
    if (t.assignee && (claim || old.assignee !== t.assignee)) await authorize(c, p, t.assignee)
    if (t.intervention && t.status === 'done') fail(409, 'Resolva o pedido de intervenção antes de concluir.')
    if (old.status !== t.status || data.dependsOn) await checkDependencies(c, p, t, old.id)
    if (old.status === 'done' && t.status !== 'done') await disallowReferences(c, old.id, true)
    checkGithub(p, t)
    if (old.githubIssue && t.githubIssue !== old.githubIssue)
      fail(409, 'O vínculo da issue não pode ser alterado.')
    const moved = (old.columnId || old.status) !== t.columnId
    if (moved || (data.beforeId !== undefined && data.beforeId !== old.id)) {
      // The deferred uniqueness constraint allows shifting a whole column
      // without reserving sentinel positions or rewriting unrelated tasks.
      await c.query(
        `UPDATE nexo_tasks SET position=position-1
        WHERE "projectId"=$1 AND "laneKey"=$2 AND position>$3`,
        [p.id, old.columnId || old.status, old.position],
      )
      if (data.beforeId) {
        const target = await c.query<{ position: number }>(
          `WITH shifted AS (
          UPDATE nexo_tasks SET position=position+1
          WHERE "projectId"=$1 AND "laneKey"=$2 AND id<>$3 AND position>=(
            SELECT position FROM nexo_tasks WHERE id=$4 AND "projectId"=$1 AND "laneKey"=$2 AND id<>$3
          ) RETURNING id, position
        ) SELECT position-1 AS position FROM shifted WHERE id=$4`,
          [p.id, t.columnId, t.id, data.beforeId],
        )
        t.position =
          target.rows[0]?.position ?? fail(409, 'O destino mudou. Atualize o quadro e tente novamente.')
      } else {
        t.position = (
          await one<{ n: number }>(
            c,
            `SELECT count(*)::int AS n FROM nexo_tasks
          WHERE "projectId"=$1 AND "laneKey"=$2 AND id<>$3`,
            [p.id, t.columnId, t.id],
          )
        ).n
      }
    }
    const { task } = await one<{ task: Task }>(
      c,
      `UPDATE nexo_tasks t
      SET title=$2,description=$3,status=$4,priority=$5,labels=$6,assignee=$7,position=$8,handoff=$9,
        "dueDate"=$10,"githubIssue"=$11,"githubHash"=$12,color=$13,steps=$14,version=version+1,"updatedAt"=clock_timestamp(),
        "columnId"=$15,"dependsOn"=$16,intervention=$17,"interventionMemberId"=$18,
        "handoffPending"="handoffPending" AND $4='doing' AND assignee IS NOT DISTINCT FROM $7,
        "handoffFrom"=CASE WHEN $4='doing' AND assignee IS NOT DISTINCT FROM $7 THEN "handoffFrom" END,
        "elapsedSeconds"=CASE WHEN $4='done' OR $17::text IS NOT NULL OR $19::boolean THEN ${timerTotal} ELSE "elapsedSeconds" END,
        "timerStartedAt"=CASE WHEN $4<>'done' AND $17::text IS NULL AND NOT $19::boolean THEN "timerStartedAt" END,
        "startedAt"=CASE WHEN $4 IN ('doing','review') THEN COALESCE("startedAt",clock_timestamp()) ELSE "startedAt" END,
        "completedAt"=CASE WHEN $4='done' THEN COALESCE("completedAt",clock_timestamp()) END
      WHERE id=$1 RETURNING ${taskJson} AS task`,
      [
        t.id,
        t.title,
        t.description,
        t.status,
        t.priority,
        t.labels,
        t.assignee,
        t.position,
        t.handoff,
        t.dueDate,
        t.githubIssue,
        t.githubHash,
        t.color,
        JSON.stringify(t.steps),
        t.columnId,
        t.dependsOn,
        t.intervention,
        t.interventionMemberId,
        !!p.pauseOnReview && old.status !== 'review' && t.status === 'review',
      ],
    )
    const trace = await this.track(c, task, t.actor, claim ? 'claim' : 'edit', old, replaceSessionId)
    const key = p.key + '-' + task.number
    const fields = [
      'title',
      'description',
      'status',
      'columnId',
      'priority',
      'labels',
      'assignee',
      'position',
      'handoff',
      'dueDate',
      'githubIssue',
      'githubHash',
      'color',
      'steps',
      'dependsOn',
      'intervention',
      'interventionMemberId',
      'timerStartedAt',
      'handoffPending',
    ] as const
    const changes = fields.filter((field) => !isDeepStrictEqual(old[field], task[field]))
    const reassigned = changes.includes('assignee')
    const action =
      t.intervention !== old.intervention || t.interventionMemberId !== old.interventionMemberId
        ? (t.intervention ? 'solicitou intervenção em ' : 'resolveu a intervenção em ') + key
        : changes.includes('dependsOn')
          ? 'atualizou as dependências de ' + key
          : claim
            ? 'assumiu ' + key
            : moved
              ? 'moveu ' + key + ' para ' + column.name
              : old.position !== t.position
                ? 'reordenou ' + key
                : t.handoff !== old.handoff
                  ? 'registrou contexto em ' + key
                  : t.assignee !== old.assignee
                    ? t.assignee
                      ? 'atribuiu ' + key + ' a ' + t.assignee
                      : 'removeu o responsável de ' + key
                    : changes.includes('steps')
                      ? 'atualizou o checklist de ' +
                        key +
                        ' (' +
                        t.steps.filter((step) => step.done).length +
                        '/' +
                        t.steps.length +
                        ')'
                      : 'atualizou ' + key
    await record(
      c,
      p.id,
      trace.actor,
      action,
      t.id,
      t.handoff !== old.handoff ? old.handoff : null,
      trace.sessionId,
      {
        eventKind: claim ? 'claim' : reassigned ? 'assign' : 'update',
        fromAgent: reassigned ? old.assignee : null,
        toAgent: reassigned || claim ? task.assignee : null,
        summary:
          task.requestId !== old.requestId ? await requestSummary(c, task.intervention ? task : old) : null,
        changes,
      },
    )
    return task
  }

  async handoffTask(input: z.input<typeof transfer>) {
    const data = parse(transfer, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, data)
      const { old } = await one<{ old: Task }>(c, `SELECT ${taskJson} AS old FROM nexo_tasks t WHERE id=$1`, [
        data.taskId,
      ])
      requireEditable(old)
      checkInvitedAgent(data.agent, old)
      checkVersion(old.version, data.version)
      if (old.status !== 'doing' || old.intervention || old.handoffPending)
        fail(409, 'Use uma tarefa em andamento sem intervenção ou transferência pendente.')
      if (old.assignee !== data.agent) fail(409, 'A tarefa pertence a outro responsável.')
      if (data.toAgent === data.agent) fail(400, 'Escolha outro agente para receber a tarefa.')
      if (
        !(await c.query('SELECT FROM nexo_agents WHERE "projectId"=$1 AND name=$2', [p.id, data.toAgent]))
          .rowCount
      )
        fail(400, 'Cadastre o agente de destino neste projeto primeiro.')
      await authorize(c, p, data.toAgent)

      // The desktop can route idle work, but cannot impersonate an MCP lease.
      const client = mcp.getStore()
      const { rows } = await c.query<Pick<Session, 'id' | 'agent' | 'processId'>>(
        `SELECT id,agent,"processId" FROM nexo_sessions s WHERE "taskId"=$1 AND ${sessionActive} FOR UPDATE`,
        [old.id],
      )
      const live = rows[0]
      if (client && (!live || live.processId !== client.processId || live.agent !== data.agent))
        fail(409, 'A transferência exige a execução do agente nesta conexão MCP.')
      if (live) {
        if (!client) fail(409, 'Libere a sessão ativa pelo MCP antes de transferir no aplicativo.')
        await c.query(
          `UPDATE nexo_sessions SET "endedAt"=statement_timestamp(),"lastSeenAt"=statement_timestamp(),
          "externalId"=COALESCE("externalId",$2) WHERE id=$1`,
          [live.id, client.externalId],
        )
      }
      const { task } = await one<{ task: Task }>(
        c,
        `UPDATE nexo_tasks t SET
        assignee=$2,"handoffFrom"=$3,"handoffPending"=true,handoff=$4,version=version+1,
        "updatedAt"=statement_timestamp(),"elapsedSeconds"=${timerTotal},"timerStartedAt"=NULL,
        "lastAgent"=CASE WHEN $5 THEN $3 ELSE "lastAgent" END
        WHERE id=$1 RETURNING ${taskJson} AS task`,
        [old.id, data.toAgent, data.agent, data.handoff, !!client],
      )
      const returning = old.handoffFrom === data.toAgent
      await record(
        c,
        p.id,
        client ? data.agent : data.actor,
        (returning ? 'devolveu ' : 'transferiu ') + p.key + '-' + task.number + ' para ' + data.toAgent,
        old.id,
        old.handoff === data.handoff ? null : old.handoff,
        live?.id,
        {
          eventKind: returning ? 'return' : 'handoff',
          fromAgent: data.agent,
          toAgent: data.toAgent,
          summary: data.handoff,
          changes: [
            'assignee',
            'handoffPending',
            ...(old.handoff !== data.handoff ? ['handoff'] : []),
            ...(old.timerStartedAt ? ['timerStartedAt', 'elapsedSeconds'] : []),
          ],
        },
      )
      return task
    })
  }

  private async receiveTask(c: PoolClient, p: Project, old: Task, agent: string) {
    if (!mcp.getStore()) fail(400, 'O aceite exige a conexão MCP do agente de destino.')
    if (!old.handoffPending || old.status !== 'doing' || old.assignee !== agent || old.intervention)
      fail(409, 'Não há transferência disponível para este agente nesta tarefa.')
    await authorize(c, p, agent)
    const { task } = await one<{ task: Task }>(
      c,
      `UPDATE nexo_tasks t SET
       "handoffPending"=false,"updatedAt"=statement_timestamp(),version=version+1
       WHERE id=$1 RETURNING ${taskJson} AS task`,
      [old.id],
    )
    const trace = await this.track(c, task, agent, 'claim', old)
    await record(
      c,
      p.id,
      agent,
      'aceitou ' + p.key + '-' + task.number + ' de ' + old.handoffFrom,
      old.id,
      null,
      trace.sessionId,
      { eventKind: 'accept', fromAgent: old.handoffFrom, toAgent: agent, changes: ['handoffPending'] },
    )
    return task
  }

  async acceptHandoff(input: z.input<typeof receive>) {
    const data = parse(receive, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, data)
      const { old, ready } = await one<{ old: Task; ready: boolean }>(
        c,
        `SELECT ${taskJson} AS old,(${eligible}) AS ready FROM nexo_tasks t WHERE id=$1`,
        [data.taskId],
      )
      requireEditable(old)
      checkInvitedAgent(data.agent, old)
      checkVersion(old.version, data.version)
      if (!ready) fail(409, 'Resolva as pendências antes de assumir a tarefa.')
      return this.receiveTask(c, p, old, data.agent)
    })
  }

  async claimNext(input: { projectId: string; agent: string; replaceSessionId?: string }) {
    const data = parse(z.object({ projectId: uuid, agent: person, replaceSessionId: uuid.optional() }), input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, data)
      checkInvitedAgent(data.agent)
      const { rows } = await c.query<{ task: Task }>(`SELECT ${taskJson} AS task ${nextEligible}`, [
        p.id,
        data.agent,
      ])
      const task = rows[0]?.task
      if (data.replaceSessionId && task?.status !== 'doing') fail(409, 'A tarefa em execução mudou.')
      if (!task) return null
      if (task.status === 'doing') {
        if (task.handoffPending) {
          if (data.replaceSessionId) fail(409, 'A tarefa aguarda aceite e não possui sessão a substituir.')
          return this.receiveTask(c, p, task, data.agent)
        }
        const trace = await this.track(c, task, data.agent, 'claim', task, data.replaceSessionId)
        if (trace.sessionId)
          await record(
            c,
            p.id,
            trace.actor,
            'retomou ' + p.key + '-' + task.number,
            task.id,
            null,
            trace.sessionId,
            { eventKind: 'resume', toAgent: data.agent },
          )
        return task
      }
      return this.edit(
        c,
        p,
        task,
        {
          taskId: task.id,
          version: task.version,
          assignee: data.agent,
          status: 'doing',
          actor: data.agent,
        },
        true,
      )
    })
  }

  async addNote(input: AddNote) {
    const n = parse(newNote, input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, n)
      const { t } = await one<{ t: Task }>(c, `SELECT ${taskJson} AS t FROM nexo_tasks t WHERE id=$1`, [
        n.taskId,
      ])
      requireEditable(t)
      if (n.githubCommentId && (!t.githubIssue || n.kind !== 'comment'))
        fail(400, 'Comentário do GitHub sem issue vinculada.')
      const { note } = await one<{ note: Note }>(
        c,
        `INSERT INTO nexo_notes AS n ("taskId",author,kind,body,"githubCommentId")
        VALUES ($1,$2,$3,$4,$5) RETURNING to_jsonb(n) AS note`,
        [n.taskId, n.author, n.kind, n.body, n.githubCommentId],
      )
      const action = n.kind === 'analysis' ? 'adicionou uma análise em ' : 'comentou em '
      const trace = await this.track(c, t, n.author, 'note', t)
      await record(c, p.id, n.author, action + p.key + '-' + t.number, n.taskId, null, trace.sessionId, {
        eventKind: 'note',
      })
      return note
    })
  }

  async linkNote(input: { noteId: string; githubCommentId: number; body?: string }) {
    const n = parse(z.object({ noteId: uuid, githubCommentId: positive, body: body.optional() }), input)
    return this.transaction(async (c) => {
      const p = await lockProject(c, n)
      const { rows } = await c.query<{ note: Note; number: number }>(
        `
        UPDATE nexo_notes n SET "githubCommentId"=$2,body=COALESCE($3,n.body)
        FROM nexo_tasks t WHERE n.id=$1 AND t."deletedAt" IS NULL AND NOT t.locked AND n.kind='comment' AND n."taskId"=t.id AND t."githubIssue" IS NOT NULL
          AND (n."githubCommentId" IS NULL OR n."githubCommentId"=$2)
        RETURNING to_jsonb(n) AS note,t.number`,
        [n.noteId, n.githubCommentId, n.body],
      )
      const result = rows[0] ?? fail(409, 'Este comentário não pode ser vinculado.')
      await record(
        c,
        p.id,
        'GitHub',
        'sincronizou um comentário em ' + p.key + '-' + result.number,
        result.note.taskId,
      )
      return result.note
    })
  }

  // Reuse claim_next ordering and limit text before it crosses the database
  // connection. Notes and full activity are only loaded on explicit request.
  async brief(input: z.input<typeof briefInput>): Promise<Brief> {
    const { projectId, agent, taskId } = parse(briefInput, input)
    const { rows } = await this.pool.query<Brief>(
      `WITH candidate AS (SELECT id ${nextEligible})
      SELECT p.locked AS "projectLocked", CASE WHEN t.id IS NOT NULL THEN json_build_object(
        'id',t.id,'key',p.key || '-' || t.number,'version',t.version,'title',t.title,'status',t.status,
        'assignee',t.assignee,'handoffFrom',t."handoffFrom",'handoffPending',t."handoffPending",
        'locked',t.locked,'intervention',left(t.intervention,240),'interventionMemberId',t."interventionMemberId",
        'context',left(coalesce(nullif(t.handoff,''),t.description),800),
        'truncated',length(coalesce(nullif(t.handoff,''),t.description))>800 OR coalesce(length(t.intervention)>240,false),
        'stepsDone',(SELECT count(*) FROM jsonb_array_elements(t.steps) step WHERE step->>'done'='true'),
        'stepsTotal',jsonb_array_length(t.steps),
        'nextStep',(SELECT step->>'title' FROM jsonb_array_elements(t.steps) step WHERE step->>'done'='false' LIMIT 1),
        'activeAgent',(SELECT agent FROM nexo_sessions s WHERE s."taskId"=t.id AND ${sessionActive})
      ) END AS task,
      CASE WHEN t.id IS NULL THEN NULL
        WHEN p.locked OR NOT (${eligible}) THEN 'get_task'
        WHEN t."handoffPending" AND t.assignee=$2 THEN 'accept_handoff'
        WHEN t.id=(SELECT id FROM candidate) THEN 'claim_next'
        ELSE 'get_task' END AS "nextAction"
      FROM nexo_projects p LEFT JOIN nexo_tasks t
        ON t.id=coalesce($3::uuid,(SELECT id FROM candidate)) AND t."projectId"=p.id AND t."deletedAt" IS NULL
      WHERE p.id=$1 AND p."deletedAt" IS NULL`,
      [projectId, agent, taskId],
    )
    const brief = rows[0] ?? fail(404, 'Projeto não encontrado.')
    if (taskId && !brief.task) fail(404, 'Tarefa não encontrada neste projeto.')
    return brief
  }

  async context(input: { projectId: string; agent?: string; taskId?: string }): Promise<Context> {
    const { projectId, agent, taskId } = parse(
      z.object({ projectId: uuid, agent: person.optional(), taskId: uuid.optional() }),
      input,
    )
    const { rows } = await this.pool.query<Context>(
      `
      WITH current_task AS (
        SELECT * FROM nexo_tasks t WHERE "projectId"=$1 AND t."deletedAt" IS NULL AND
          CASE WHEN $3::uuid IS NOT NULL THEN id=$3 AND (NOT "handoffPending" OR $2::text IS NULL OR assignee=$2)
            ELSE status='doing' AND NOT "handoffPending" AND ($2::text IS NULL OR assignee=$2) END
        ORDER BY ${columnOrder},position LIMIT 1
      )
      SELECT to_jsonb(p) AS project,
        COALESCE((SELECT json_agg(a ORDER BY a.name) FROM nexo_agents a WHERE a."projectId"=$1),'[]') AS agents,
        COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC)
          FROM nexo_sessions s JOIN current_task t ON t.id=s."taskId"),'[]') AS sessions,
        (SELECT ${taskJson} FROM current_task t) AS current,
        (SELECT ${taskJson} FROM nexo_tasks t WHERE "projectId"=$1 AND (status='todo' OR "handoffPending") AND t."deletedAt" IS NULL AND ${eligible} AND NOT p.locked
          AND ($2::text IS NULL OR assignee=$2 OR assignee IS NULL) ORDER BY "handoffPending" DESC,${columnOrder},position LIMIT 1) AS next,
        COALESCE((SELECT json_agg(n ORDER BY n."createdAt") FROM (SELECT n.* FROM nexo_notes n
          JOIN current_task t ON t.id=n."taskId" ORDER BY n."createdAt" DESC LIMIT ${detailLimit}) n),'[]') AS notes,
        COALESCE((SELECT json_agg(q) FROM (
          SELECT id,number,title,status,assignee,priority,version,position,"columnId",locked,"dependsOn",intervention,"interventionMemberId","handoffPending","handoffFrom" FROM nexo_tasks t
          WHERE "projectId"=$1 AND status <> 'done' AND t."deletedAt" IS NULL
          ORDER BY ${columnOrder},position LIMIT ${queueLimit}
        ) q),'[]') AS queue,
        (SELECT count(*)::int FROM nexo_tasks t WHERE "projectId"=$1 AND status <> 'done' AND t."deletedAt" IS NULL) AS "queueTotal",
        COALESCE((SELECT json_agg(a) FROM (
          SELECT * FROM nexo_activity WHERE "projectId"=$1 ORDER BY "createdAt" DESC LIMIT 30
        ) a),'[]') AS activity
      FROM nexo_projects p WHERE id=$1 AND p."deletedAt" IS NULL`,
      [projectId, agent, taskId],
    )
    const context = rows[0] ?? fail(404, 'Projeto não encontrado.')
    if (taskId && !context.current) fail(404, 'Tarefa não encontrada neste projeto.')
    return context
  }

  async metrics(input: { projectId: string; timeZone?: string }): Promise<Metrics> {
    const { projectId, timeZone } = parse(
      z.object({
        projectId: uuid,
        // Fuso IANA de quem consulta. Sem ele, vale o fuso do processo do Nexo.
        timeZone: z
          .string()
          .max(64)
          .refine((zone) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone: zone })
              return true
            } catch {
              return false
            }
          })
          .default(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
      }),
      input,
    )
    const { rows } = await this.pool.query<Metrics>(
      `
      WITH tasks AS (
        SELECT id,status,priority,assignee,"dueDate","completedAt","startedAt",steps,
          ("completedAt" AT TIME ZONE $2)::date AS completed
        FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL
      ), calendar AS (
        SELECT (now() AT TIME ZONE $2)::date - days AS day
        FROM generate_series(13,0,-1) AS days
      ), stats AS (
        SELECT count(*)::int AS total,
          json_build_object(
            'todo',count(*) FILTER (WHERE status='todo'),
            'doing',count(*) FILTER (WHERE status='doing'),
            'review',count(*) FILTER (WHERE status='review'),
            'done',count(*) FILTER (WHERE status='done')
          ) AS "byStatus",
          json_build_object(
            'urgent',count(*) FILTER (WHERE priority='urgent'),
            'high',count(*) FILTER (WHERE priority='high'),
            'medium',count(*) FILTER (WHERE priority='medium'),
            'low',count(*) FILTER (WHERE priority='low')
          ) AS "byPriority",
          COALESCE(round(100.0 * count("completedAt")/nullif(count(*),0)),0)::int AS "completionRate",
          (count(*) FILTER (WHERE status <> 'done' AND "dueDate" < (SELECT max(day) FROM calendar)))::int AS overdue,
          (count(*) FILTER (WHERE completed >= (SELECT max(day)-6 FROM calendar)))::int AS "completedLast7Days",
          round(avg(extract(epoch FROM "completedAt"-"startedAt")/3600),2)::float8 AS "averageCycleHours"
        FROM tasks
      )
      SELECT stats.*,
        (SELECT count(*)::int FROM nexo_agents WHERE "projectId"=$1) AS agents,
        (SELECT count(*)::int FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId" WHERE ${sessionActive}) AS "activeSessions",
        (SELECT COALESCE(sum(jsonb_array_length(steps)),0)::int FROM tasks) AS "totalSteps",
        (SELECT count(*)::int FROM tasks CROSS JOIN LATERAL jsonb_array_elements(steps) AS step WHERE step->>'done'='true') AS "doneSteps",
        (SELECT json_agg(d ORDER BY date) FROM (
          SELECT day AS date,count(completed) AS completed FROM calendar LEFT JOIN tasks ON completed=day GROUP BY day
        ) d) AS daily,
        COALESCE((SELECT json_agg(a) FROM (
          SELECT assignee,count(*) AS total,count(completed) AS done FROM tasks
          GROUP BY assignee ORDER BY total DESC,assignee
        ) a),'[]') AS "byAssignee"
      FROM stats WHERE EXISTS (SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)`,
      [projectId, timeZone],
    )
    return rows[0] ?? fail(404, 'Projeto não encontrado.')
  }
}
