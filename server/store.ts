import { checkRecipient } from './attention.js'
import { applyMigration } from './migrations.js'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { schema } from './schema.js'
import {
  fail,
  checkVersion,
  checkDependencies,
  disallowReferences,
  destination,
  eligible,
  columnOrder,
  laneOrder,
  requireEditable,
  timerTotal,
  endWork,
  remapColumns,
  settleSteps,
} from './management.js'
import {
  stages,
  type Trash,
  providers,
  type Agent,
  type Session,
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
  type TaskTemplate,
} from './types.js'

import {
  uuid,
  positive,
  person,
  body,
  newProject,
  projectPatch,
  newTask,
  taskPatch,
  newNote,
  busy,
  githubKey,
  taskJson,
  detailLimit,
  queueLimit,
  TrashAction,
  Change,
  taskChange,
  projectChange,
  receive,
  transfer,
  briefInput,
  parse,
} from './store-schemas.js'
import {
  activeSql,
  sessionActive,
  sessionJson,
  ClientIdentity,
  mcp,
  canAdmin,
  requireAccepted,
  mcpActor,
  providerFor,
  rememberAgent,
  restricted,
  authorize,
  checkBoard,
  checkInvitedAgent,
  lockIntegrations,
  requireLease,
  one,
  lockProject,
  requestSummary,
  record,
  checkGithub,
  QueueItem,
  nextEligible,
  Brief,
  Context,
  Metrics,
} from './store-support.js'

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

/** Padrão ILIKE com %, _ e \\ escapados. */
function like(query: string | undefined) {
  return query === undefined ? null : '%' + query.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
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

  /**
   * Leituras que declaram o agente (get_brief, get_context) respeitam allowedAgents e
   * allowedProviders. No MCP local a identidade é declarada pelo cliente: é uma
   * convenção cooperativa, não um limite de segurança. Para isolar, use convites.
   */
  async checkRead(input: { projectId?: string; taskId?: string; agent?: string }, client: string) {
    if (!input?.agent) return
    const c = await this.pool.connect()
    try {
      const { rows } = await c.query<{ p: Project }>(
        `SELECT to_jsonb(p) AS p FROM nexo_projects p
         WHERE id=COALESCE($1::uuid,(SELECT "projectId" FROM nexo_tasks WHERE id=$2::uuid))`,
        [input.projectId ?? null, input.taskId ?? null],
      )
      if (rows[0]) await authorize(c, rows[0].p, input.agent, client)
    } finally {
      c.release()
    }
  }

  /** Apaga atividade e sessões encerradas mais antigas que days. Tarefas e notas ficam. */
  async prune(input: { days: number }) {
    const { days } = parse(z.object({ days: z.number().int().min(30).max(36500) }), input)
    return this.transaction(async (c) => {
      const activity = await c.query(
        `DELETE FROM nexo_activity WHERE "createdAt" < now() - make_interval(days => $1)`,
        [days],
      )
      const sessions = await c.query(
        `DELETE FROM nexo_sessions WHERE "endedAt" IS NOT NULL AND "endedAt" < now() - make_interval(days => $1)`,
        [days],
      )
      return { activity: activity.rowCount ?? 0, sessions: sessions.rowCount ?? 0 }
    })
  }

  /** Preenche a nova tarefa com o modelo do projeto; campos enviados têm prioridade. */
  private async withTemplate(input: CreateTask & { template?: string }) {
    if (!input || typeof input !== 'object' || !input.template) return input
    const { template, ...rest } = input
    const { rows } = await this.pool.query<{ t: TaskTemplate | null }>(
      `SELECT (SELECT x FROM jsonb_array_elements(templates) x WHERE x->>'name'=$2) AS t
       FROM nexo_projects WHERE id=$1::uuid`,
      [parse(uuid, input.projectId), template],
    )
    const t = rows[0]?.t ?? fail(404, 'Modelo não encontrado neste projeto.')
    return {
      ...(t.title ? { title: t.title } : {}),
      description: t.description,
      steps: t.steps.map((title) => ({ title, done: false })),
      labels: t.labels,
      priority: t.priority,
      ...rest,
    } as CreateTask
  }

  async migrate() {
    await applyMigration(this.pool, '001-core', schema)
    await applyMigration(
      this.pool,
      '005-templates',
      `ALTER TABLE nexo_projects ADD COLUMN IF NOT EXISTS templates jsonb NOT NULL DEFAULT '[]'::jsonb`,
    )
    // Transições de status como dado, autoria da conclusão e reaberturas:
    // base para tempo em revisão, retrabalho e entregas por agente.
    await applyMigration(
      this.pool,
      '006-tracking',
      `ALTER TABLE nexo_activity ADD COLUMN IF NOT EXISTS "fromStatus" text, ADD COLUMN IF NOT EXISTS "toStatus" text;
      ALTER TABLE nexo_tasks ADD COLUMN IF NOT EXISTS "completedBy" text,
        ADD COLUMN IF NOT EXISTS "reopenCount" integer NOT NULL DEFAULT 0;
      UPDATE nexo_tasks SET "completedBy"=assignee WHERE status='done' AND "completedBy" IS NULL;
      CREATE INDEX IF NOT EXISTS nexo_activity_kind ON nexo_activity ("projectId","eventKind","createdAt" DESC);
      CREATE INDEX IF NOT EXISTS nexo_tasks_completed ON nexo_tasks ("projectId","completedAt")
        WHERE "deletedAt" IS NULL AND "completedAt" IS NOT NULL;`,
    )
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
      // Pausa o cronômetro sem mudar a versão: liberar não é edição da tarefa.
      await c.query(
        `UPDATE nexo_tasks SET "elapsedSeconds"=${timerTotal},"timerStartedAt"=NULL
        WHERE id=$1 AND "timerStartedAt" IS NOT NULL`,
        [taskId],
      )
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
    labels?: string[]
    dueBefore?: string
    query?: string
    limit?: number
    offset?: number
  }): Promise<
    (QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent' | 'labels'>)[]
  > {
    const { projectId, status, assignee, needsIntervention, labels, dueBefore, query, limit, offset } = parse(
      z.object({
        projectId: uuid,
        status: z.enum(stages).optional(),
        assignee: person.optional(),
        needsIntervention: z.boolean().optional(),
        labels: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
        dueBefore: z.iso.date().optional(),
        query: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(500).default(200),
        offset: z.number().int().min(0).max(100000).default(0),
      }),
      input,
    )
    const { rows } = await this.pool.query<
      QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent' | 'labels'>
    >(
      `
      SELECT id,number,title,status,position,assignee,priority,version,to_char("dueDate",'YYYY-MM-DD') AS "dueDate"
      ,"columnId",intervention,"interventionMemberId",locked,"dependsOn","handoffFrom","handoffPending","lastAgent",to_jsonb("timerStartedAt") AS "timerStartedAt","elapsedSeconds",labels
      FROM nexo_tasks t WHERE "projectId"=$1 AND "deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)
      AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR assignee=$3)
      AND ($4::boolean IS NULL OR (intervention IS NOT NULL)=$4)
      AND ($5::text[] IS NULL OR labels && $5::text[])
      AND ($6::date IS NULL OR "dueDate" < $6::date)
      AND ($7::text IS NULL OR title ILIKE $7 OR description ILIKE $7)
      ORDER BY ${laneOrder('$1')},position LIMIT $8 OFFSET $9`,
      [
        projectId,
        status,
        assignee,
        needsIntervention,
        labels ?? null,
        dueBefore ?? null,
        like(query),
        limit,
        offset,
      ],
    )
    return rows
  }

  /** Busca textual em título, descrição, handoff e notas, num projeto ou em todos. */
  async searchTasks(input: { query: string; projectId?: string; limit?: number }) {
    const { query, projectId, limit } = parse(
      z.object({
        query: z.string().trim().min(2).max(200),
        projectId: uuid.optional(),
        limit: z.number().int().min(1).max(100).default(30),
      }),
      input,
    )
    const { rows } = await this.pool.query<{
      id: string
      projectId: string
      key: string
      number: number
      title: string
      status: Stage
      match: 'title' | 'description' | 'handoff' | 'note'
    }>(
      `
      SELECT t.id,t."projectId",p.key,t.number,t.title,t.status,
        CASE WHEN t.title ILIKE $1 THEN 'title' WHEN t.description ILIKE $1 THEN 'description'
          WHEN t.handoff ILIKE $1 THEN 'handoff' ELSE 'note' END AS match
      FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
      WHERE t."deletedAt" IS NULL AND p."deletedAt" IS NULL AND ($2::uuid IS NULL OR t."projectId"=$2)
        AND (t.title ILIKE $1 OR t.description ILIKE $1 OR t.handoff ILIKE $1
          OR EXISTS(SELECT 1 FROM nexo_notes n WHERE n."taskId"=t.id AND n.body ILIKE $1))
      ORDER BY (t.title ILIKE $1) DESC,(t.status='done'),t."updatedAt" DESC LIMIT $3`,
      [like(query), projectId ?? null, limit],
    )
    return rows
  }

  /** Dependências de uma tarefa e quem depende dela. */
  async taskLinks(input: { taskId: string }) {
    const { taskId } = parse(z.object({ taskId: uuid }), input)
    const { rows } = await this.pool.query<{ blockers: QueueItem[]; dependents: QueueItem[] }>(
      `
      SELECT
        COALESCE((SELECT json_agg(json_build_object('id',d.id,'number',d.number,'title',d.title,'status',d.status) ORDER BY d.number)
          FROM nexo_tasks d WHERE d.id=ANY(t."dependsOn") AND d."deletedAt" IS NULL),'[]') AS blockers,
        COALESCE((SELECT json_agg(json_build_object('id',d.id,'number',d.number,'title',d.title,'status',d.status) ORDER BY d.number)
          FROM nexo_tasks d WHERE t.id=ANY(d."dependsOn") AND d."deletedAt" IS NULL),'[]') AS dependents
      FROM nexo_tasks t WHERE t.id=$1 AND t."deletedAt" IS NULL`,
      [taskId],
    )
    return rows[0] ?? fail(404, 'Tarefa não encontrada.')
  }

  /** Atividade do projeto do mais recente ao mais antigo, por cursor (createdAt, id). */
  async activityPage(input: unknown) {
    const { projectId, cursor, limit } = parse(
      z.object({
        projectId: uuid,
        cursor: z.object({ at: z.iso.datetime({ offset: true }), id: uuid }).nullish(),
        limit: z.number().int().min(1).max(500).default(200),
      }),
      input,
    )
    const { rows } = await this.pool.query<{ a: Activity }>(
      `SELECT to_jsonb(a) AS a FROM nexo_activity a WHERE "projectId"=$1
       ${cursor ? 'AND ("createdAt",id) < ($3::timestamptz,$4::uuid)' : ''}
       ORDER BY "createdAt" DESC,id DESC LIMIT $2`,
      [projectId, limit + 1, ...(cursor ? [cursor.at, cursor.id] : [])],
    )
    const items = rows.slice(0, limit).map((r) => r.a)
    const last = items.at(-1)
    return { items, next: rows.length > limit && last ? { at: last.createdAt, id: last.id } : null }
  }

  /** Etiquetas em uso no projeto, com cor e contagem. */
  async listLabels(input: { projectId: string }) {
    const { projectId } = parse(z.object({ projectId: uuid }), input)
    const { rows } = await this.pool.query<{ name: string; color: string | null; tasks: number }>(
      `
      WITH used AS (
        SELECT label,count(*)::int AS tasks FROM nexo_tasks t, unnest(t.labels) label
        WHERE t."projectId"=$1 AND t."deletedAt" IS NULL GROUP BY label
      ), known AS (
        SELECT k.label FROM nexo_projects p, jsonb_object_keys(p."labelColors") AS k(label) WHERE p.id=$1
      )
      SELECT l.label AS name,p."labelColors"->>l.label AS color,coalesce(u.tasks,0) AS tasks
      FROM (SELECT label FROM used UNION SELECT label FROM known) l
      LEFT JOIN used u ON u.label=l.label CROSS JOIN nexo_projects p WHERE p.id=$1 AND p."deletedAt" IS NULL
      ORDER BY tasks DESC,name`,
      [projectId],
    )
    return rows
  }

  /** Visão do portal de convidados: só os campos expostos e os comentários, numa consulta. */
  async guestBoard(projectId: string) {
    parse(uuid, projectId)
    const { rows } = await this.pool.query<{
      project: Pick<Project, 'id' | 'key' | 'name' | 'description' | 'columns' | 'locked'> | null
      tasks: Pick<
        Task,
        | 'id'
        | 'number'
        | 'title'
        | 'description'
        | 'handoff'
        | 'steps'
        | 'status'
        | 'columnId'
        | 'locked'
        | 'version'
        | 'assignee'
        | 'interventionMemberId'
        | 'intervention'
      >[]
      notes: Pick<Note, 'id' | 'taskId' | 'author' | 'body' | 'kind'>[]
    }>(
      `
      SELECT
        (SELECT json_build_object('id',id,'key',key,'name',name,'description',description,'columns',columns,'locked',locked)
          FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) AS project,
        COALESCE((SELECT json_agg(json_build_object('id',t.id,'number',t.number,'title',t.title,'description',t.description,
          'handoff',t.handoff,'steps',t.steps,'status',t.status,'columnId',t."columnId",'locked',t.locked,'version',t.version,
          'assignee',t.assignee,'interventionMemberId',t."interventionMemberId",'intervention',t.intervention)
          ORDER BY ${laneOrder('$1')},t.position)
          FROM nexo_tasks t WHERE t."projectId"=$1 AND t."deletedAt" IS NULL),'[]') AS tasks,
        COALESCE((SELECT json_agg(json_build_object('id',n.id,'taskId',n."taskId",'author',n.author,'body',n.body,'kind',n.kind)
          ORDER BY n."createdAt") FROM (SELECT n.* FROM nexo_notes n JOIN nexo_tasks t ON t.id=n."taskId"
          WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND n.kind='comment'
          ORDER BY n."createdAt" DESC LIMIT 2000) n),'[]') AS notes`,
      [projectId],
    )
    return rows[0]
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
        COALESCE((SELECT json_agg(to_jsonb(a) || jsonb_build_object('previousHandoff',left(h.body,300)) ORDER BY a."createdAt" DESC)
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
        data.templates ||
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
          columns=$6,"allowedAgents"=$7,"allowedProviders"=$8,"labelColors"=$9,locked=$10,archived=$11,"pauseOnReview"=$12,
          templates=$13 WHERE id=$1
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
          JSON.stringify(p.templates ?? []),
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
        await record(c, p.id, mcpActor(x.actor), 'excluiu definitivamente ' + key, null, null, null, {
          eventKind: 'purge',
        })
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
        null,
        null,
        { eventKind: action },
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
      // claim_next já inicia o cronômetro: start_timer repetido é inofensivo.
      if (start && old.timerStartedAt) return old
      if (!start && !old.timerStartedAt) fail(409, 'O cronômetro está parado.')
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

  /** origin carrega datas reais de uma importação, para não inflar as métricas do dia. */
  async createTask(
    input: CreateTask,
    creationId?: string,
    origin?: { createdAt?: string; completedAt?: string },
  ) {
    const t = parse(newTask, await this.withTemplate(input))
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
      t.steps = settleSteps(t.steps, t.status, t, true)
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
         "dueDate","githubIssue","githubHash","startedAt","completedAt",color,steps,"createdBy","columnId","dependsOn",intervention,"interventionMemberId",id,"createdAt","completedBy")
        VALUES ($1,
          (SELECT last_number FROM seq),
          $2,$3,$4,$5,$6,$7,
          (SELECT count(*) FROM nexo_tasks WHERE "projectId"=$1 AND "laneKey"=$15),
          $8,$9,$10,$11,
          CASE WHEN $4 IN ('doing','review') THEN clock_timestamp() END,
          CASE WHEN $4='done' THEN COALESCE($20::timestamptz,clock_timestamp()) END,$12,$13,$14,$15,$16,$17,$18,coalesce($19::uuid,gen_random_uuid()),
          COALESCE($21::timestamptz,clock_timestamp()),CASE WHEN $4='done' THEN $7 END)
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
          origin?.completedAt ?? null,
          origin?.createdAt ?? null,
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
        {
          eventKind: 'create',
          toAgent: task.assignee,
          summary: await requestSummary(c, task),
          toStatus: task.status,
        },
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
    t.steps = settleSteps(t.steps, t.status, data, old.status !== 'done')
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
        "timerStartedAt"=CASE WHEN $4<>'done' AND $17::text IS NULL AND NOT $19::boolean
          THEN CASE WHEN $20::boolean THEN COALESCE("timerStartedAt",clock_timestamp()) ELSE "timerStartedAt" END END,
        "startedAt"=CASE
          WHEN status='done' AND $4<>'done' THEN CASE WHEN $4 IN ('doing','review') THEN clock_timestamp() END
          WHEN $4 IN ('doing','review') THEN COALESCE("startedAt",clock_timestamp()) ELSE "startedAt" END,
        "completedAt"=CASE WHEN $4='done' THEN COALESCE("completedAt",clock_timestamp()) END,
        "completedBy"=CASE WHEN $4='done' THEN CASE WHEN status='done' THEN "completedBy" ELSE $7 END END,
        "reopenCount"="reopenCount"+(status='done' AND $4<>'done')::int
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
        // Assumir pela fila já conta tempo: o agente não precisa de start_timer.
        claim,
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
        eventKind: claim
          ? 'claim'
          : t.intervention !== old.intervention
            ? t.intervention
              ? 'request'
              : 'resolve'
            : reassigned
              ? 'assign'
              : 'update',
        fromStatus: old.status !== task.status ? old.status : null,
        toStatus: old.status !== task.status ? task.status : null,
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

  /**
   * Explica uma fila vazia: o que espera e por quê, e execuções sem sessão
   * viva há mais de 30 minutos. Não reatribui nada: a pessoa decide.
   */
  async queueStatus(input: { projectId: string; agent: string }) {
    const data = parse(z.object({ projectId: uuid, agent: person }), input)
    const { rows } = await this.pool.query<{
      key: string
      title: string
      status: Stage
      assignee: string | null
      reason: 'locked' | 'intervention' | 'dependencies' | 'assigned' | 'stale'
      idleMinutes: number | null
    }>(
      `SELECT p.key||'-'||t.number AS key,t.title,t.status,t.assignee,
        CASE WHEN t.status='doing' THEN 'stale'
          WHEN t.locked THEN 'locked'
          WHEN t.intervention IS NOT NULL THEN 'intervention'
          WHEN NOT (${eligible}) THEN 'dependencies'
          ELSE 'assigned' END AS reason,
        CASE WHEN t.status='doing' THEN (extract(epoch FROM statement_timestamp()-
          COALESCE((SELECT max(s."lastSeenAt") FROM nexo_sessions s WHERE s."taskId"=t.id),t."updatedAt"))/60)::int END AS "idleMinutes"
      FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
      WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND (
        (t.status='todo' AND (NOT (${eligible}) OR t.assignee<>$2))
        OR (t.status='doing' AND t.assignee IS DISTINCT FROM $2 AND NOT t."handoffPending"
          AND NOT EXISTS (SELECT 1 FROM nexo_sessions s WHERE s."taskId"=t.id AND ${sessionActive})
          AND COALESCE((SELECT max(s."lastSeenAt") FROM nexo_sessions s WHERE s."taskId"=t.id),t."updatedAt")
            < statement_timestamp()-interval '30 minutes'))
      ORDER BY (t.status='doing') DESC,${laneOrder('$1')},t.position LIMIT 10`,
      [data.projectId, data.agent],
    )
    const waiting = rows.filter((r) => r.reason !== 'stale').map(({ idleMinutes: _, ...r }) => r)
    const stale = rows.filter((r) => r.reason === 'stale').map(({ reason: _, status: __, ...r }) => r)
    return {
      task: null,
      reason:
        waiting.length || stale.length ? 'Nenhuma tarefa elegível para este agente.' : 'A fila está vazia.',
      waiting,
      stale,
    }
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
        ORDER BY ${laneOrder('$1')},position LIMIT 1
      )
      SELECT jsonb_build_object('id',p.id,'key',p.key,'name',p.name,'repo',p.repo,'locked',p.locked,
        'description',p.description,'columns',p.columns) AS project,
        COALESCE((SELECT json_agg(a ORDER BY a.name) FROM nexo_agents a WHERE a."projectId"=$1),'[]') AS agents,
        COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC)
          FROM nexo_sessions s JOIN current_task t ON t.id=s."taskId"),'[]') AS sessions,
        (SELECT ${taskJson} FROM current_task t) AS current,
        (SELECT ${taskJson} FROM nexo_tasks t WHERE "projectId"=$1 AND (status='todo' OR "handoffPending") AND t."deletedAt" IS NULL AND ${eligible} AND NOT p.locked
          AND ($2::text IS NULL OR assignee=$2 OR assignee IS NULL) ORDER BY "handoffPending" DESC,${laneOrder('$1')},position LIMIT 1) AS next,
        COALESCE((SELECT json_agg(n ORDER BY n."createdAt") FROM (SELECT n.* FROM nexo_notes n
          JOIN current_task t ON t.id=n."taskId" ORDER BY n."createdAt" DESC LIMIT ${detailLimit}) n),'[]') AS notes,
        COALESCE((SELECT json_agg(q) FROM (
          SELECT id,number,title,status,assignee,priority,version,position,"columnId",locked,"dependsOn",intervention,"interventionMemberId","handoffPending","handoffFrom" FROM nexo_tasks t
          WHERE "projectId"=$1 AND status <> 'done' AND t."deletedAt" IS NULL
          ORDER BY ${laneOrder('$1')},position LIMIT ${queueLimit}
        ) q),'[]') AS queue,
        (SELECT count(*)::int FROM nexo_tasks t WHERE "projectId"=$1 AND status <> 'done' AND t."deletedAt" IS NULL) AS "queueTotal",
        COALESCE((SELECT json_agg(a) FROM (
          SELECT id,"taskId",actor,action,"sessionId","eventKind","fromStatus","toStatus","createdAt"
          FROM nexo_activity WHERE "projectId"=$1 ORDER BY "createdAt" DESC LIMIT 15
        ) a),'[]') AS activity
      FROM nexo_projects p WHERE id=$1 AND p."deletedAt" IS NULL`,
      [projectId, agent, taskId],
    )
    const context = rows[0] ?? fail(404, 'Projeto não encontrado.')
    if (taskId && !context.current) fail(404, 'Tarefa não encontrada neste projeto.')
    return context
  }

  async metrics(input: { projectId: string; timeZone?: string; days?: number }): Promise<Metrics> {
    const { projectId, timeZone, days } = parse(
      z.object({
        projectId: uuid,
        // Fuso IANA de quem consulta. Sem ele, vale o fuso do processo do Nexo (TZ).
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
        days: z.number().int().min(7).max(90).default(14),
      }),
      input,
    )
    const query = this.pool.query<Metrics>(
      `
      WITH tasks AS (
        SELECT id,status,priority,assignee,"dueDate","completedAt","startedAt","createdAt",steps,"columnId",
          "completedBy","reopenCount",
          ("completedAt" AT TIME ZONE $2)::date AS completed,
          extract(epoch FROM "completedAt"-"startedAt")/3600 AS cycle
        FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL
      ), calendar AS (
        SELECT (now() AT TIME ZONE $2)::date - n AS day
        FROM generate_series($3::int-1,0,-1) AS n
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
          (count(*) FILTER (WHERE completed >= (SELECT min(day) FROM calendar)))::int AS "completedInWindow",
          round(avg(cycle)::numeric,2)::float8 AS "averageCycleHours",
          round((percentile_cont(0.5) WITHIN GROUP (ORDER BY cycle))::numeric,2)::float8 AS "medianCycleHours",
          count(cycle)::int AS "cycleSample",
          round(avg(extract(epoch FROM "completedAt"-"createdAt")/3600)::numeric,2)::float8 AS "averageLeadHours",
          COALESCE(sum("reopenCount"),0)::int AS reopened,
          (count(*) FILTER (WHERE status='done' AND steps @> '[{"done":false}]'))::int AS "doneWithOpenSteps"
        FROM tasks
      ), phases AS (
        -- Cada transição dura até a próxima da mesma tarefa: base do tempo em revisão.
        SELECT "toStatus",extract(epoch FROM lead("createdAt") OVER (PARTITION BY "taskId" ORDER BY "createdAt")-"createdAt")/3600 AS hours
        FROM nexo_activity WHERE "projectId"=$1 AND "toStatus" IS NOT NULL AND "taskId" IN (SELECT id FROM tasks)
      )
      SELECT stats.*,
        $3::int AS days,
        COALESCE((SELECT json_agg(h ORDER BY h.hours DESC) FROM (
          -- Sessões são o registro de tempo por agente: início, último sinal e fim.
          SELECT s.agent,count(DISTINCT s."taskId")::int AS tasks,
            round((sum(extract(epoch FROM COALESCE(s."endedAt",s."lastSeenAt")-s."startedAt"))/3600)::numeric,2)::float8 AS hours
          FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId"
          WHERE s."startedAt" >= (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2
          GROUP BY s.agent
        ) h),'[]') AS "agentHours",
        (SELECT json_build_object(
            'handoffs',count(*) FILTER (WHERE "eventKind"='handoff'),
            'returns',count(*) FILTER (WHERE "eventKind"='return'),
            'acceptHours',round((avg(wait) FILTER (WHERE "eventKind"='handoff' AND next='accept'))::numeric,2)::float8)
          FROM (SELECT "eventKind",
              extract(epoch FROM lead("createdAt") OVER w-"createdAt")/3600 AS wait,
              lead("eventKind") OVER w AS next
            FROM nexo_activity WHERE "projectId"=$1 AND "eventKind" IN ('handoff','return','accept')
              AND "createdAt" >= (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2
            WINDOW w AS (PARTITION BY "taskId" ORDER BY "createdAt")) x
        ) AS transfers,
        (SELECT round(avg(hours)::numeric,2)::float8 FROM phases WHERE "toStatus"='review') AS "averageReviewHours",
        (SELECT count(*)::int FROM tasks t WHERE status<>'done' AND EXISTS (
          SELECT 1 FROM nexo_tasks dep JOIN nexo_tasks me ON me.id=t.id
          WHERE dep.id=ANY(me."dependsOn") AND (dep.status<>'done' OR dep."deletedAt" IS NOT NULL))) AS blocked,
        (SELECT count(*)::int FROM nexo_agents WHERE "projectId"=$1) AS agents,
        (SELECT count(*)::int FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId" WHERE ${sessionActive}) AS "activeSessions",
        (SELECT COALESCE(sum(jsonb_array_length(steps)),0)::int FROM tasks) AS "totalSteps",
        (SELECT count(*)::int FROM tasks CROSS JOIN LATERAL jsonb_array_elements(steps) AS step WHERE step->>'done'='true') AS "doneSteps",
        (SELECT json_agg(d ORDER BY date) FROM (
          SELECT day AS date,
            (SELECT count(*) FROM tasks WHERE completed=day)::int AS completed,
            (SELECT count(*) FROM tasks WHERE ("createdAt" AT TIME ZONE $2)::date=day)::int AS created
          FROM calendar
        ) d) AS daily,
        COALESCE((SELECT json_object_agg(lane,n) FROM (
          SELECT COALESCE("columnId",status) AS lane,count(*)::int AS n FROM tasks GROUP BY 1
        ) l),'{}') AS "byColumn",
        COALESCE((SELECT json_agg(a) FROM (
          -- Entregas contam para quem era responsável ao concluir; o aberto, para o atual.
          SELECT who AS assignee,count(*)::int AS total,count(*) FILTER (WHERE status='done')::int AS done
          FROM (SELECT CASE WHEN status='done' THEN COALESCE("completedBy",assignee) ELSE assignee END AS who,status FROM tasks) x
          GROUP BY who ORDER BY total DESC,who
        ) a),'[]') AS "byAssignee"
      FROM stats WHERE EXISTS (SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)`,
      [projectId, timeZone, days],
    )
    // O Node e o PostgreSQL têm listas de fusos distintas: um nome aceito aqui
    // e recusado lá é erro de entrada, não falha do servidor.
    const { rows } = await query.catch((error: { code?: string }) =>
      error.code === '22023' ? fail(400, 'Fuso horário desconhecido: ' + timeZone) : Promise.reject(error),
    )
    return rows[0] ?? fail(404, 'Projeto não encontrado.')
  }
}
