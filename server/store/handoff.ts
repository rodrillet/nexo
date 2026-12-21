import { transaction, loadTask } from './db.js'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { fail, checkVersion, eligible, laneOrder, requireEditable, timerTotal } from '../management.js'
import { type Session, type Project, type Stage, type Task } from '../types.js'
import { uuid, person, taskJson, receive, transfer, parse } from '../store-schemas.js'
import {
  sessionActive,
  mcp,
  authorize,
  checkInvitedAgent,
  one,
  lockProject,
  record,
  nextEligible,
} from '../store-support.js'
import { track } from './sessions.js'
import { edit } from './tasks.js'

export async function handoffTask(pool: Pool, input: z.input<typeof transfer>) {
  const data = parse(transfer, input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, data)
    const old = await loadTask(c, data.taskId)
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

export async function receiveTask(c: PoolClient, p: Project, old: Task, agent: string) {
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
  const trace = await track(c, task, agent, 'claim', old)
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

export async function acceptHandoff(pool: Pool, input: z.input<typeof receive>) {
  const data = parse(receive, input)
  return transaction(pool, async (c) => {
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
    return receiveTask(c, p, old, data.agent)
  })
}

/**
 * Explica uma fila vazia: o que espera e por quê, e execuções sem sessão
 * viva há mais de 30 minutos. Não reatribui nada: a pessoa decide.
 */
export async function queueStatus(pool: Pool, input: { projectId: string; agent: string }) {
  const data = parse(z.object({ projectId: uuid, agent: person }), input)
  const { rows } = await pool.query<{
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

/**
 * Explica a distribuição depois de um claim: a regra que escolheu a tarefa, o que
 * ficou para trás e por quê, e a carga aberta do agente. Contagens zeradas não vêm.
 */
export async function distribution(pool: Pool, input: { projectId: string; agent: string; taskId: string }) {
  const data = parse(z.object({ projectId: uuid, agent: person, taskId: uuid }), input)
  const { rows } = await pool.query<{
    last: string | null
    urgent: boolean
    locked: number
    intervention: number
    dependencies: number
    assigned: number
    load: number
    remaining: number
  }>(
    `SELECT
      (SELECT a."eventKind" FROM nexo_activity a WHERE a."taskId"=$3 ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1) AS last,
      COALESCE(bool_or(t.id=$3 AND t.priority='urgent'),false) AS urgent,
      (count(*) FILTER (WHERE t.status='todo' AND t.locked))::int AS locked,
      (count(*) FILTER (WHERE t.status='todo' AND NOT t.locked AND t.intervention IS NOT NULL))::int AS intervention,
      (count(*) FILTER (WHERE t.status='todo' AND NOT t.locked AND t.intervention IS NULL AND NOT (${eligible})))::int AS dependencies,
      (count(*) FILTER (WHERE t.status='todo' AND (${eligible}) AND t.assignee IS NOT NULL AND t.assignee<>$2))::int AS assigned,
      (count(*) FILTER (WHERE t.assignee=$2 AND t.status IN ('doing','review')))::int AS load,
      (count(*) FILTER (WHERE t.status='todo' AND (${eligible}) AND (t.assignee IS NULL OR t.assignee=$2)))::int AS remaining
    FROM nexo_tasks t WHERE t."projectId"=$1 AND t."deletedAt" IS NULL`,
    [data.projectId, data.agent, data.taskId],
  )
  const { last, urgent, load, remaining, ...skipped } = rows[0]
  return {
    rule:
      last === 'resume'
        ? 'Retomada: você já executava esta tarefa.'
        : last === 'accept'
          ? 'Transferência destinada a você.'
          : urgent
            ? 'Urgente: passa à frente da fila.'
            : 'Primeira elegível na ordem das colunas e da posição manual.',
    skipped: Object.fromEntries(Object.entries(skipped).filter(([, n]) => n > 0)),
    load,
    remaining,
  }
}

export async function claimNext(
  pool: Pool,
  input: { projectId: string; agent: string; replaceSessionId?: string },
) {
  const data = parse(z.object({ projectId: uuid, agent: person, replaceSessionId: uuid.optional() }), input)
  return transaction(pool, async (c) => {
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
        return receiveTask(c, p, task, data.agent)
      }
      const trace = await track(c, task, data.agent, 'claim', task, data.replaceSessionId)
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
    return edit(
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
