import { transaction } from './db.js'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { fail, timerTotal } from '../management.js'
import { type Session, type Task } from '../types.js'
import { uuid, parse } from '../store-schemas.js'
import { summarize, usageSources, type ModelUsage, type SessionUsage } from '../usage.js'
import {
  sessionActive,
  sessionJson,
  mcp,
  mcpActor,
  providerFor,
  rememberAgent,
  checkInvitedAgent,
  one,
  lockProject,
  record,
} from '../store-support.js'

export async function listSessions(
  pool: Pool,
  input: { projectId: string; taskId?: string },
): Promise<Session[]> {
  const { projectId, taskId } = parse(z.object({ projectId: uuid, taskId: uuid.optional() }), input)
  const { rows } = await pool.query<{ session: Session }>(
    `SELECT ${sessionJson} AS session FROM nexo_sessions s
    JOIN nexo_tasks t ON s."taskId"=t.id WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) AND ($2::uuid IS NULL OR t.id=$2)
    ORDER BY s."lastSeenAt" DESC`,
    [projectId, taskId],
  )
  return rows.map((r) => r.session)
}

/**
 * Grava os tokens e o custo estimado de uma execução. Vale para a conversa que a
 * abriu (mesmo externalId); gravar de novo substitui, porque o cliente manda o total.
 */
/**
 * Identificação declarada pelo agente (ou pela pessoa, por elicitação): vale
 * para as execuções abertas da conexão. A origem detectada pelo ambiente não é
 * sobrescrita; modelo e provedor declarados valem mais que o valor anterior.
 */
export async function identify(
  pool: Pool,
  processId: string | undefined,
  input: { provider?: string; model?: string; origin?: string },
) {
  const text = z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\x00-\x1f\x7f]+$/)
  const { provider, model, origin } = parse(
    z
      .object({ provider: text.optional(), model: text.max(120).optional(), origin: text.optional() })
      .refine((x) => x.provider || x.model || x.origin, 'Informe provider, model ou origin.'),
    input,
  )
  parse(uuid, processId)
  const { rows } = await pool.query<{ id: string }>(
    `WITH changed AS (
      UPDATE nexo_sessions s SET model=COALESCE($2,model),provider=COALESCE($3,provider),
        environment=COALESCE(environment,$4)
      WHERE "processId"=$1 AND "endedAt" IS NULL RETURNING id,"taskId"
    ), told AS (
      SELECT pg_notify('nexo_change',t."projectId"::text) FROM changed c JOIN nexo_tasks t ON t.id=c."taskId"
    ) SELECT id FROM changed, (SELECT count(*) FROM told) n`,
    [processId, model ?? null, provider ?? null, origin ?? null],
  )
  return { recorded: { provider, model, origin }, sessions: rows.length }
}

export async function recordUsage(
  pool: Pool,
  input: { sessionId: string; source: SessionUsage['source']; models: ModelUsage[] },
  /** Conexão que abriu a execução: vale como dona quando a sessão ainda não tem ID de conversa. */
  processId?: string,
) {
  const tokens = z.number().int().min(0).max(1e12)
  const { sessionId, source, models } = parse(
    z.object({
      sessionId: uuid,
      source: z.enum(usageSources),
      models: z
        .array(
          z.object({
            model: z.string().regex(/^[\w.[\]:-]{1,120}$/),
            longContext: z.boolean().optional(),
            inputTokens: tokens,
            outputTokens: tokens,
            cacheReadTokens: tokens,
            cacheWriteTokens: tokens,
            cacheWrite1hTokens: tokens.optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
    input,
  )
  const externalId = mcp.getStore()?.externalId ?? null
  if (!externalId && !processId) fail(400, 'Informe clientSessionId, o ID real da conversa.')
  const usage = summarize(models, source)
  const { rows } = await pool.query<{ taskId: string }>(
    `UPDATE nexo_sessions SET usage=$3 WHERE id=$1 AND ("externalId"=$2 OR "processId"=$4) RETURNING "taskId"`,
    [sessionId, externalId, JSON.stringify(usage), processId ?? null],
  )
  if (!rows[0]) fail(409, 'A execução não pertence a esta conversa.')
  return { sessionId, taskId: rows[0].taskId, usage }
}

/** Execuções recentes da conversa ou da conexão: base para repartir o uso lido do registro. */
export async function conversationRuns(pool: Pool, externalId: string | undefined, processId: string) {
  parse(uuid, processId)
  const { rows } = await pool.query<{ session: Session }>(
    `SELECT ${sessionJson} AS session FROM nexo_sessions s
    WHERE ("externalId"=$1 OR "processId"=$2) AND "startedAt" > now()-interval '30 days'
    ORDER BY "startedAt" DESC LIMIT 500`,
    [externalId ?? null, processId],
  )
  return rows.map((r) => r.session)
}

export async function heartbeat(pool: Pool, processId: string) {
  // An expired or superseded connection can never silently regain ownership.
  await pool.query(
    `UPDATE nexo_sessions s SET "lastSeenAt"=clock_timestamp()
    WHERE "processId"=$1 AND ${sessionActive}`,
    [processId],
  )
}

export async function endSessions(pool: Pool, processId: string, taskId?: string) {
  const { rowCount } = await pool.query(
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

// A sessão pertence à conexão que a abriu ou a outra conexão da mesma conversa
// (mesmo externalId), como a CLI chamada por um hook. Liberar nunca assume tarefa.
export async function releaseSession(pool: Pool, input: { taskId: string }) {
  const { taskId } = parse(z.object({ taskId: uuid }), input)
  const client = mcp.getStore() ?? fail(400, 'A liberação exige a própria conexão MCP.')
  return transaction(pool, async (c) => {
    const p = await lockProject(c, { taskId })
    const { rows } = await c.query<{ id: string; agent: string; number: number }>(
      `UPDATE nexo_sessions s SET "endedAt"=statement_timestamp(),"lastSeenAt"=statement_timestamp(),
        "externalId"=COALESCE("externalId",$3)
       FROM nexo_tasks t WHERE t.id=s."taskId" AND s."taskId"=$1 AND ${sessionActive}
         AND (s."processId"=$2 OR ($3::text IS NOT NULL AND s."externalId"=$3))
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
export async function track(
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
  const environment = identity.environment ?? null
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
      "externalId"=COALESCE("externalId",$2),environment=COALESCE(environment,$4),
      provider=COALESCE(provider,$5),
      "endedAt"=CASE WHEN $3::boolean THEN NULL ELSE statement_timestamp() END WHERE id=$1`,
      [sessionId, externalId, running || operation === 'note', environment, identity.provider ?? null],
    )
  } else if (
    operation === 'note' &&
    current?.active &&
    externalId &&
    current.externalId === externalId &&
    actor === current.agent
  ) {
    // Outra conexão da mesma conversa, como a CLI de um hook: a nota entra na
    // execução viva, sem abrir outra sessão nem renovar a reserva.
    sessionId = current.id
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
      ("processId","taskId",agent,client,"externalId",model,environment,provider,"startedAt","lastSeenAt","endedAt")
      VALUES ($1,$2,$3,$4,$5,$7,$8,$9,statement_timestamp(),statement_timestamp(),
        CASE WHEN $6::boolean THEN NULL ELSE statement_timestamp() END) RETURNING id`,
        [
          processId,
          taskId,
          actor,
          client,
          externalId,
          running && operation !== 'note',
          identity.model,
          environment,
          identity.provider ?? null,
        ],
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
