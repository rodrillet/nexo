import { isDeepStrictEqual } from 'node:util'
import { transaction, loadTask } from './db.js'
import { checkRecipient } from '../attention.js'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  fail,
  checkVersion,
  checkDependencies,
  disallowReferences,
  destination,
  eligible,
  requireEditable,
  timerTotal,
  endWork,
  settleSteps,
} from '../management.js'
import {
  type AddNote,
  type CreateTask,
  type Note,
  type Project,
  type Task,
  type UpdateTask,
  type TaskTemplate,
} from '../types.js'
import {
  uuid,
  positive,
  body,
  newTask,
  taskPatch,
  newNote,
  taskJson,
  Change,
  taskChange,
  parse,
} from '../store-schemas.js'
import {
  sessionActive,
  mcp,
  canAdmin,
  requireAccepted,
  mcpActor,
  authorize,
  checkInvitedAgent,
  lockIntegrations,
  requireLease,
  one,
  lockProject,
  requestSummary,
  record,
  checkGithub,
} from '../store-support.js'
import { track } from './sessions.js'

/** Preenche a nova tarefa com o modelo do projeto; campos enviados têm prioridade. */
async function withTemplate(pool: Pool, input: CreateTask & { template?: string }) {
  if (!input || typeof input !== 'object' || !input.template) return input
  const { template, ...rest } = input
  const { rows } = await pool.query<{ t: TaskTemplate | null }>(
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

export async function changeTimer(pool: Pool, action: 'start' | 'stop', input: Change & { taskId: string }) {
  const x = parse(taskChange, input)
  return transaction(pool, async (c) => {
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
export async function createTask(
  pool: Pool,
  input: CreateTask,
  creationId?: string,
  origin?: { createdAt?: string; completedAt?: string },
) {
  const t = parse(newTask, await withTemplate(pool, input))
  return transaction(pool, async (c) => {
    const project = await lockProject(c, t)
    const column = destination(project, input)
    t.status = column.status
    t.columnId = column.id
    if (mcp.getStore() && t.status === 'doing' && input.assignee === undefined) t.assignee = mcpActor(t.actor)
    checkInvitedAgent(t.actor, undefined, t)
    await checkRecipient(c, project.id, t.interventionMemberId, t.intervention)
    if (t.assignee) await authorize(c, project, t.assignee)
    if (t.status === 'done' && t.intervention) fail(409, 'Resolva o pedido de intervenção antes de concluir.')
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
    const trace = await track(c, task, t.actor, 'create')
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

export async function resolveRequest(
  pool: Pool,
  input: unknown,
  member: { id: string; name: string; projectId: string },
) {
  const data = parse(z.object({ taskId: uuid, version: positive }).strict(), input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, data)
    if (p.id !== member.projectId) fail(403, 'Projeto inválido.')
    const old = await loadTask(c, data.taskId)
    requireEditable(old)
    const access = await c.query(
      `SELECT id FROM nexo_members WHERE id=$1 AND "projectId"=$2 AND role='editor' AND "revokedAt" IS NULL AND "expiresAt">now() FOR SHARE`,
      [member.id, p.id],
    )
    if (!access.rowCount || !old.intervention || old.interventionMemberId !== member.id)
      fail(403, 'Somente o destinatário pode resolver este pedido.')
    return edit(c, p, old, { ...data, intervention: null, actor: member.name })
  })
}

export async function updateTask(pool: Pool, input: UpdateTask) {
  const data = parse(taskPatch, input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, data)
    const old = await loadTask(c, data.taskId)
    checkInvitedAgent(data.actor, old, data)
    requireEditable(old, data.locked === false)
    if (data.locked !== undefined) {
      if (!canAdmin(p.id, pool)) fail(403, 'O proprietário controla bloqueios no aplicativo.')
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
    return edit(c, p, old, data)
  })
}

export async function edit(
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
      // Assumir já conta tempo, pela fila ou movendo o cartão para si pelo MCP:
      // o agente não precisa de start_timer.
      claim || (!!mcp.getStore() && old.status !== 'doing' && t.status === 'doing' && !!t.assignee),
    ],
  )
  const trace = await track(c, task, t.actor, claim ? 'claim' : 'edit', old, replaceSessionId)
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

export async function addNote(pool: Pool, input: AddNote) {
  const n = parse(newNote, input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, n)
    const t = await loadTask(c, n.taskId)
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
    const trace = await track(c, t, n.author, 'note', t)
    await record(c, p.id, n.author, action + p.key + '-' + t.number, n.taskId, null, trace.sessionId, {
      eventKind: 'note',
    })
    return note
  })
}

export async function linkNote(
  pool: Pool,
  input: { noteId: string; githubCommentId: number; body?: string },
) {
  const n = parse(z.object({ noteId: uuid, githubCommentId: positive, body: body.optional() }), input)
  return transaction(pool, async (c) => {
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
