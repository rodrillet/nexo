import { applyMigration } from './migrations.js'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { schema } from './schema.js'
import { fail } from './management.js'
import type { Project, Snapshot, Storage } from './types.js'
import { uuid, person, busy, githubKey, parse } from './store-schemas.js'
import { ClientIdentity, mcp, authorize, checkBoard, one } from './store-support.js'
import { transaction } from './store/db.js'
import * as sessions from './store/sessions.js'
import * as reads from './store/reads.js'
import * as projects from './store/projects.js'
import * as tasks from './store/tasks.js'
import * as handoff from './store/handoff.js'
import * as views from './store/views.js'
import * as rules from './store/rules.js'
import * as memories from './store/memories.js'
import * as metrics from './store/metrics.js'

export { uniqueMessage } from './store/db.js'

/** Argumentos de uma operação de store/*.ts, sem o pool que a Store injeta. */
type Args<F> = F extends (pool: Pool, ...args: infer A) => unknown ? A : never

/**
 * Fachada única do armazenamento. As operações vivem em store/*.ts, agrupadas por
 * assunto; aqui ficam a API pública, a identidade do chamador e as rotinas de manutenção.
 */
export class Store implements Storage {
  constructor(readonly pool: Pool) {}

  /**
   * Leituras que declaram o agente (get_brief, get_context) respeitam allowedAgents e
   * allowedProviders. No MCP local a identidade é declarada pelo cliente: é uma
   * convenção cooperativa, não um limite de segurança. Para isolar, use convites.
   * Com convite, client fica de fora, como nas escritas (checkBoard): vale o provedor
   * do cadastro do agente, não o nome que o cliente MCP declara.
   */
  async checkRead(input: { projectId?: string; taskId?: string; agent?: string }, client?: string) {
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
    return transaction(this.pool, async (c) => {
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
    await applyMigration(this.pool, '007-memories', memories.memoriesSchema)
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
        environment: z.string().trim().min(1).max(64).nullish(),
        provider: z.string().trim().min(1).max(64).nullish(),
      }),
      identity,
    )
    return mcp.run(value, run)
  }

  // Agentes e sessões
  createAgent(...args: Args<typeof projects.createAgent>) {
    return projects.createAgent(this.pool, ...args)
  }
  listAgents(...args: Args<typeof projects.listAgents>) {
    return projects.listAgents(this.pool, ...args)
  }
  listSessions(...args: Args<typeof sessions.listSessions>) {
    return sessions.listSessions(this.pool, ...args)
  }
  heartbeat(...args: Args<typeof sessions.heartbeat>) {
    return sessions.heartbeat(this.pool, ...args)
  }
  endSessions(...args: Args<typeof sessions.endSessions>) {
    return sessions.endSessions(this.pool, ...args)
  }
  releaseSession(...args: Args<typeof sessions.releaseSession>) {
    return sessions.releaseSession(this.pool, ...args)
  }
  /** Grava o que o agente declarou nas execuções abertas da conexão atual. */
  identifySession(input: Parameters<typeof sessions.identify>[2], processId = mcp.getStore()?.processId) {
    return sessions.identify(this.pool, processId, input)
  }
  conversationRuns(...args: Args<typeof sessions.conversationRuns>) {
    return sessions.conversationRuns(this.pool, ...args)
  }
  recordUsage(...args: Args<typeof sessions.recordUsage>) {
    return sessions.recordUsage(this.pool, ...args)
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

  // Leituras do quadro
  snapshot(): Promise<Snapshot> {
    return reads.readBoard(this.pool, false)
  }
  board(projectId?: string): Promise<Snapshot> {
    return reads.readBoard(this.pool, true, projectId)
  }
  boardSummary(projectId?: string): Promise<Snapshot> {
    return reads.readBoard(this.pool, true, projectId, true)
  }

  // Leituras por página e busca
  detailPage(...args: Args<typeof reads.detailPage>) {
    return reads.detailPage(this.pool, ...args)
  }
  listProjects(...args: Args<typeof reads.listProjects>) {
    return reads.listProjects(this.pool, ...args)
  }
  listTasks(...args: Args<typeof reads.listTasks>) {
    return reads.listTasks(this.pool, ...args)
  }
  searchTasks(...args: Args<typeof reads.searchTasks>) {
    return reads.searchTasks(this.pool, ...args)
  }
  taskLinks(...args: Args<typeof reads.taskLinks>) {
    return reads.taskLinks(this.pool, ...args)
  }
  activityPage(...args: Args<typeof reads.activityPage>) {
    return reads.activityPage(this.pool, ...args)
  }
  listLabels(...args: Args<typeof reads.listLabels>) {
    return reads.listLabels(this.pool, ...args)
  }
  guestBoard(...args: Args<typeof reads.guestBoard>) {
    return reads.guestBoard(this.pool, ...args)
  }
  getTask(...args: Args<typeof reads.getTask>) {
    return reads.getTask(this.pool, ...args)
  }
  listTrash(...args: Args<typeof reads.listTrash>) {
    return reads.listTrash(this.pool, ...args)
  }

  // Projetos e lixeira
  createProject(...args: Args<typeof projects.createProject>) {
    return projects.createProject(this.pool, ...args)
  }
  updateProject(...args: Args<typeof projects.updateProject>) {
    return projects.updateProject(this.pool, ...args)
  }
  manageProject(...args: Args<typeof projects.manageProject>) {
    return projects.manageProject(this.pool, ...args)
  }
  manageTask(...args: Args<typeof projects.manageTask>) {
    return projects.manageTask(this.pool, ...args)
  }

  // Tarefas, cronômetro e notas
  changeTimer(...args: Args<typeof tasks.changeTimer>) {
    return tasks.changeTimer(this.pool, ...args)
  }
  createTask(...args: Args<typeof tasks.createTask>) {
    return tasks.createTask(this.pool, ...args)
  }
  resolveRequest(...args: Args<typeof tasks.resolveRequest>) {
    return tasks.resolveRequest(this.pool, ...args)
  }
  updateTask(...args: Args<typeof tasks.updateTask>) {
    return tasks.updateTask(this.pool, ...args)
  }
  addNote(...args: Args<typeof tasks.addNote>) {
    return tasks.addNote(this.pool, ...args)
  }
  linkNote(...args: Args<typeof tasks.linkNote>) {
    return tasks.linkNote(this.pool, ...args)
  }

  // Fila e transferências
  handoffTask(...args: Args<typeof handoff.handoffTask>) {
    return handoff.handoffTask(this.pool, ...args)
  }
  acceptHandoff(...args: Args<typeof handoff.acceptHandoff>) {
    return handoff.acceptHandoff(this.pool, ...args)
  }
  queueStatus(...args: Args<typeof handoff.queueStatus>) {
    return handoff.queueStatus(this.pool, ...args)
  }
  distribution(...args: Args<typeof handoff.distribution>) {
    return handoff.distribution(this.pool, ...args)
  }
  claimNext(...args: Args<typeof handoff.claimNext>) {
    return handoff.claimNext(this.pool, ...args)
  }

  // Memória do projeto
  searchMemories(...args: Args<typeof memories.searchMemories>) {
    return memories.searchMemories(this.pool, ...args)
  }
  readMemory(...args: Args<typeof memories.readMemory>) {
    return memories.readMemory(this.pool, ...args)
  }
  writeMemory(...args: Args<typeof memories.writeMemory>) {
    return memories.writeMemory(this.pool, ...args)
  }
  deleteMemory(...args: Args<typeof memories.deleteMemory>) {
    return memories.deleteMemory(this.pool, ...args)
  }

  // Visões do agente
  addRule(...args: Args<typeof rules.addRule>) {
    return rules.addRule(this.pool, ...args)
  }
  removeRule(...args: Args<typeof rules.removeRule>) {
    return rules.removeRule(this.pool, ...args)
  }
  brief(...args: Args<typeof views.brief>) {
    return views.brief(this.pool, ...args)
  }
  context(...args: Args<typeof views.context>) {
    return views.context(this.pool, ...args)
  }

  // Métricas
  metrics(...args: Args<typeof metrics.metrics>) {
    return metrics.metrics(this.pool, ...args)
  }
}
