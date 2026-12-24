import type { Pool } from 'pg'
import { z } from 'zod'
import { fail, eligible, laneOrder, stalledReason } from '../management.js'
import { uuid, person, taskJson, detailLimit, queueLimit, briefInput, parse } from '../store-schemas.js'
import { sessionActive, sessionJson, nextEligible, Brief, Context } from '../store-support.js'
import { memoryIndex } from './memories.js'

// Reuse claim_next ordering and limit text before it crosses the database
// connection. Notes and full activity are only loaded on explicit request.
export async function brief(pool: Pool, input: z.input<typeof briefInput>): Promise<Brief> {
  const { projectId, agent, taskId } = parse(briefInput, input)
  const { rows } = await pool.query<Brief>(
    `WITH candidate AS (SELECT id ${nextEligible})
    SELECT p.locked AS "projectLocked",
    COALESCE((SELECT json_agg(json_build_object('id',r.id,'body',r.body) ORDER BY r."createdAt",r.id)
      FROM nexo_rules r WHERE r."projectId"=p.id),'[]') AS rules,
    ${memoryIndex('p.id')} AS memories,
    CASE WHEN t.id IS NOT NULL THEN json_build_object(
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
    -- O que este agente deixou aberto: vem antes de qualquer tarefa nova.
    COALESCE((SELECT json_agg(m) FROM (
      SELECT p.key || '-' || o.number AS key,o.title,o.status,
        (SELECT count(*) FROM jsonb_array_elements(o.steps) step WHERE step->>'done'='true') AS "stepsDone",
        jsonb_array_length(o.steps) AS "stepsTotal",
        (SELECT step->>'title' FROM jsonb_array_elements(o.steps) step WHERE step->>'done'='false' LIMIT 1) AS "nextStep"
      FROM nexo_tasks o WHERE o."projectId"=p.id AND o."deletedAt" IS NULL AND o.assignee=$2
        AND o.status IN ('doing','review') AND o.id IS DISTINCT FROM t.id
      ORDER BY (o.status='doing') DESC,o."updatedAt" LIMIT 5
    ) m),'[]') AS pending,
    COALESCE((SELECT json_agg(x) FROM (
      SELECT p.key || '-' || t.number AS key,t.title,t.assignee,${stalledReason} AS reason,
        (extract(epoch FROM statement_timestamp()-t."updatedAt")/3600)::int AS "idleHours"
      FROM nexo_tasks t WHERE t."projectId"=p.id AND t."deletedAt" IS NULL AND t.status IN ('doing','review')
        AND ${stalledReason} IS NOT NULL
      ORDER BY t."updatedAt" LIMIT 5
    ) x),'[]') AS stalled,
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

export async function context(
  pool: Pool,
  input: { projectId: string; agent?: string; taskId?: string },
): Promise<Context> {
  const { projectId, agent, taskId } = parse(
    z.object({ projectId: uuid, agent: person.optional(), taskId: uuid.optional() }),
    input,
  )
  const { rows } = await pool.query<Context>(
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
      ) a),'[]') AS activity,
      COALESCE((SELECT json_agg(json_build_object('id',r.id,'body',r.body,'author',r.author,'createdAt',r."createdAt")
        ORDER BY r."createdAt",r.id) FROM nexo_rules r WHERE r."projectId"=$1),'[]') AS rules,
      ${memoryIndex('p.id')} AS memories
    FROM nexo_projects p WHERE id=$1 AND p."deletedAt" IS NULL`,
    [projectId, agent, taskId],
  )
  const context = rows[0] ?? fail(404, 'Projeto não encontrado.')
  if (taskId && !context.current) fail(404, 'Tarefa não encontrada neste projeto.')
  return context
}
