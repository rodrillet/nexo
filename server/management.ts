import { z } from 'zod'
import type { PoolClient } from 'pg'
import { providers, stages, type Project, type Task, type Stage, type Step } from './types.js'

export const columnId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(120)
const color = z.string().regex(/^#[a-f0-9]{6}$/i)
export const boardFields = {
  pauseOnReview: z.boolean(),
  columns: z
    .array(z.object({ id: columnId, name, status: z.enum(stages), color }).strict())
    .min(4)
    .max(24)
    .refine(
      (cols) =>
        new Set(cols.map((c) => c.id)).size === cols.length &&
        stages.every((status) => cols.some((c) => c.status === status && c.id === status)),
    ),
  allowedAgents: z
    .array(name)
    .max(200)
    .refine((names) => new Set(names).size === names.length),
  allowedProviders: z
    .array(z.enum(providers))
    .max(providers.length)
    .refine((names) => new Set(names).size === names.length),
  labelColors: z
    .record(
      z
        .string()
        .trim()
        .min(1)
        .max(64)
        .refine((key) => !['__proto__', 'constructor', 'prototype'].includes(key)),
      color,
    )
    .refine((dict) => Object.keys(dict).length <= 200),
  templates: z
    .array(
      z
        .object({
          name: z.string().trim().min(1).max(80),
          title: z.string().trim().max(512).default(''),
          description: z.string().max(20000).default(''),
          steps: z.array(z.string().trim().min(1).max(512)).max(50).default([]),
          labels: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
          priority: z.enum(['urgent', 'high', 'medium', 'low']).default('medium'),
        })
        .strict(),
    )
    .max(30)
    .refine((list) => new Set(list.map((t) => t.name)).size === list.length, 'Use nomes únicos nos modelos.'),
}
export const taskOptions = {
  columnId: columnId.nullable(),
  completeSteps: z
    .boolean()
    .optional()
    .describe('Ao concluir, marca como feitas as etapas abertas. Use só para trabalho verificado.'),
  dependsOn: z
    .array(z.uuid().toLowerCase())
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
  interventionMemberId: z
    .uuid()
    .toLowerCase()
    .nullable()
    .describe('UUID de list_recipients. Use null para um pedido geral.'),
  intervention: z.string().trim().min(1).max(4000).nullable(),
}
export const priorityLevels = ['urgent', 'high', 'medium', 'low'] as const
/** Limites dos campos de tarefa, compartilhados pelo MCP, pelo HTTP e pelo Store. */
export const taskBase = {
  title: z.string().trim().min(1).max(512),
  description: z.string().max(131072),
  steps: z.array(z.object({ title: z.string().trim().min(1).max(512), done: z.boolean() }).strict()).max(200),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable(),
  status: z.enum(stages),
  priority: z.enum(priorityLevels),
  labels: z.array(z.string().trim().min(1).max(64)).max(50),
  dueDate: z.iso.date().nullable(),
  handoff: z.string().max(131072),
}
/** Marcações pontuais do checklist, aplicadas sobre o estado salvo. */
export const stepOps = z
  .array(z.object({ index: z.number().int().min(0).max(199), done: z.boolean() }).strict())
  .min(1)
  .max(200)
  .describe('Marque etapas pelo índice (0 = primeira) sem reenviar o checklist.')
/**
 * Aplica stepOps e impede entrar em done com etapas abertas, salvo completeSteps.
 * Tarefas já concluídas continuam editáveis, inclusive as antigas.
 */
export function settleSteps(
  steps: Step[],
  status: Stage,
  change: { steps?: Step[]; stepOps?: z.output<typeof stepOps>; completeSteps?: boolean },
  entering: boolean,
): Step[] {
  if (change.stepOps && change.steps) fail(400, 'Use steps ou stepOps, não os dois.')
  let next = steps
  if (change.stepOps) {
    next = steps.map((s) => ({ ...s }))
    for (const op of change.stepOps)
      (next[op.index] ?? fail(400, 'A etapa ' + (op.index + 1) + ' não existe.')).done = op.done
  }
  if (status !== 'done' || !entering) return next
  const open = next.filter((s) => !s.done).length
  if (!open) return next
  if (change.completeSteps) return next.map((s) => ({ ...s, done: true }))
  fail(
    409,
    (open === 1 ? '1 etapa aberta' : open + ' etapas abertas') +
      '. Marque com stepOps ou envie completeSteps: true para concluir trabalho verificado.',
  )
}
export function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status })
}
export function checkVersion(current: number, supplied: number | undefined) {
  if (current !== supplied) fail(409, 'A versão mudou. Releia os dados antes de salvar.')
}

export function destination(p: Project, data: { status?: Stage; columnId?: string | null }, old?: Task) {
  const status = data.status ?? old?.status ?? 'todo'
  const id =
    data.columnId === undefined && old?.status === status ? old.columnId || status : data.columnId || status
  const column = p.columns.find((c) => c.id === id)
  if (!column || (data.status && data.status !== column.status))
    fail(409, 'A coluna não corresponde à etapa. Atualize o quadro.')
  return column
}

export const timerTotal = `"elapsedSeconds"+coalesce(greatest(0,extract(epoch FROM statement_timestamp()-"timerStartedAt")),0)`
/**
 * Por que uma tarefa aberta está parada, ou NULL. Em andamento sem sessão viva há
 * 30 minutos, em andamento sem nenhuma atualização há 4 horas, ou em revisão sem
 * movimento há 24 horas. Só diagnóstico: ninguém é reatribuído por isso.
 */
export const stalledReason = `CASE
    WHEN t.status='doing' AND NOT t."handoffPending" AND t.intervention IS NULL
      AND NOT EXISTS (SELECT 1 FROM nexo_sessions s WHERE s."taskId"=t.id AND s."endedAt" IS NULL
        AND s."lastSeenAt" > statement_timestamp()-interval '75 seconds')
      AND COALESCE((SELECT max(s."lastSeenAt") FROM nexo_sessions s WHERE s."taskId"=t.id),t."updatedAt")
        < statement_timestamp()-interval '30 minutes' THEN 'no_session'
    WHEN t.status='doing' AND t.intervention IS NULL AND t."updatedAt" < statement_timestamp()-interval '4 hours' THEN 'idle'
    WHEN t.status='review' AND t.intervention IS NULL AND t."updatedAt" < statement_timestamp()-interval '24 hours' THEN 'review_idle'
  END`
export const eligible = `NOT t.locked AND t.intervention IS NULL AND NOT EXISTS (
    SELECT 1 FROM nexo_tasks dep WHERE dep.id=ANY(t."dependsOn") AND (dep.status<>'done' OR dep."deletedAt" IS NOT NULL)
  )`
export const columnOrder = `array_position(ARRAY(SELECT col->>'id' FROM jsonb_array_elements(
    (SELECT columns FROM nexo_projects WHERE id=t."projectId")) col),coalesce(t."columnId",t.status))`
/** Ordem das colunas para consultas de um só projeto: sem correlação, o PostgreSQL calcula uma vez. */
export const laneOrder = (
  project: string,
) => `array_position(ARRAY(SELECT col->>'id' FROM jsonb_array_elements(
    (SELECT columns FROM nexo_projects WHERE id=${project})) col),coalesce(t."columnId",t.status))`

export function requireEditable(task: Task, unlock = false) {
  if (task.deletedAt) fail(404, 'A tarefa está na lixeira.')
  if (task.locked && !unlock) fail(409, 'A tarefa está bloqueada.')
}

export async function checkDependencies(
  c: PoolClient,
  p: Project,
  t: { dependsOn: string[]; status: Stage },
  id?: string,
) {
  if (t.dependsOn.length === 0) return
  const {
    rows: [r],
  } = await c.query(
    `
    WITH RECURSIVE chain(id) AS (
      SELECT unnest($2::uuid[])
      UNION
      SELECT unnest(t."dependsOn") FROM nexo_tasks t JOIN chain ON chain.id=t.id WHERE "projectId"=$1
    )
    SELECT count(*)::int AS n, bool_and(status='done') AS ready,
      EXISTS(SELECT 1 FROM chain WHERE id=$3) AS cycle
    FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL AND id=ANY($2)`,
    [p.id, t.dependsOn, id],
  )
  if (r.n !== t.dependsOn.length) fail(400, 'Escolha dependências ativas deste projeto.')
  if (r.cycle) fail(409, 'As dependências formariam um ciclo.')
  if (!r.ready && t.status !== 'todo') fail(409, 'Conclua as dependências antes de avançar.')
}

export async function disallowReferences(c: PoolClient, taskId: string, onlyStarted = false) {
  const refs = await c.query(
    `SELECT 1 FROM nexo_tasks WHERE "dependsOn" @> ARRAY[$1::uuid]
    AND (NOT $2::boolean OR status<>'todo') LIMIT 1`,
    [taskId, onlyStarted],
  )
  if (refs.rowCount) fail(409, 'Outra tarefa depende desta. Remova a dependência antes de continuar.')
}

export async function endWork(c: PoolClient, projectId: string, taskId?: string) {
  await c.query(
    `WITH paused AS (
    UPDATE nexo_tasks SET "elapsedSeconds"=${timerTotal},"timerStartedAt"=NULL,version=version+1,"updatedAt"=statement_timestamp()
    WHERE "projectId"=$1 AND ($2::uuid IS NULL OR id=$2) AND "timerStartedAt" IS NOT NULL
  ) UPDATE nexo_sessions s SET "endedAt"=least(statement_timestamp(),s."lastSeenAt"+interval '75 seconds')
    FROM nexo_tasks t WHERE t.id=s."taskId" AND t."projectId"=$1 AND ($2::uuid IS NULL OR t.id=$2)
    AND s."endedAt" IS NULL`,
    [projectId, taskId],
  )
}

// Removing a custom lane appends its cards to the default lane in the
// same phase. Keep versions in sync so an open editor cannot undo the move.
export async function remapColumns(c: PoolClient, before: Project, after: Project) {
  for (const column of before.columns) {
    const replacement = after.columns.find((x) => x.id === column.id)
    if (replacement) {
      if (replacement.status !== column.status)
        fail(409, 'A fase de uma coluna existente não pode mudar. Crie uma nova coluna.')
      continue
    }
    const { rowCount } = await c.query(
      `SELECT 1 FROM nexo_tasks WHERE "projectId"=$1 AND "columnId"=$2 AND locked LIMIT 1`,
      [before.id, column.id],
    )
    if (rowCount) fail(409, 'A coluna contém uma tarefa bloqueada.')
    await c.query(
      `WITH moved AS (
      SELECT id,row_number() OVER(ORDER BY ("deletedAt" IS NOT NULL),position,id)-1+
      (SELECT count(*) FROM nexo_tasks WHERE "projectId"=$1 AND "laneKey"=$3) AS pos
      FROM nexo_tasks WHERE "projectId"=$1 AND "columnId"=$2
    ) UPDATE nexo_tasks t SET "columnId"=$3,position=moved.pos,version=version+1,"updatedAt"=statement_timestamp()
      FROM moved WHERE t.id=moved.id`,
      [before.id, column.id, column.status],
    )
  }
}
