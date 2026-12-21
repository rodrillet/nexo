// Esquemas de entrada e constantes SQL do Store. Toda escrita passa por parse() antes do SQL.
import { z } from 'zod'
import { boardFields, taskOptions, taskBase, fail, stepOps } from './management.js'
import { defaultColumns } from './types.js'

export const uuid = z.uuid().toLowerCase()
export const positive = z.number().int().positive().safe()
export const person = z.string().trim().min(1).max(120)
export const actor = person.default('Você')
export const prose = z.string().max(131072)
export const body = prose.refine((value) => value.trim().length > 0, 'Escreva uma mensagem.')
// Nome de ícone do app (letras) ou emoji curto. Nunca marcação nem caracteres de controle.
export const projectIcon = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^\x00-\x1f\x7f<>&"'\\]+$/)
export const projectFields = z.object({
  ...boardFields,
  name: z.string().trim().min(1).max(120),
  description: prose,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  icon: projectIcon.nullable(),
  repo: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+\/[a-z0-9._-]+$/i)
    .refine((s) => !['.', '..'].includes(s.split('/')[1]))
    .nullable(),
  actor,
})
export const newProject = projectFields.extend({
  pauseOnReview: boardFields.pauseOnReview.default(false),
  columns: boardFields.columns.default(defaultColumns),
  allowedAgents: boardFields.allowedAgents.default([]),
  allowedProviders: boardFields.allowedProviders.default([]),
  labelColors: boardFields.labelColors.default({}),
  templates: boardFields.templates.default([]),
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,8}$/),
  description: prose.default(''),
  color: projectFields.shape.color.default('#6366f1'),
  icon: projectFields.shape.icon.default(null),
  repo: projectFields.shape.repo.default(null),
})
export const projectPatch = projectFields.partial().extend({
  projectId: uuid,
  actor,
  version: positive.optional(),
  locked: z.boolean().optional(),
  archived: z.boolean().optional(),
})
export const taskFields = z.object({
  ...taskOptions,
  ...taskBase,
  labels: taskBase.labels.transform((v) => [...new Set(v)]),
  assignee: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .transform((v) => v || null),
  githubHash: z.string().max(128).nullable(),
  githubIssue: positive.max(2147483647).nullable(),
  actor,
})
export const newTask = taskFields.extend({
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
export const taskPatch = taskFields.partial().extend({
  taskId: uuid,
  stepOps: stepOps.optional(),
  version: positive,
  beforeId: uuid.nullable().optional(),
  locked: z.boolean().optional(),
  actor,
})
export const newNote = z.object({
  taskId: uuid,
  author: person,
  body,
  kind: z.enum(['analysis', 'comment']).default('comment'),
  githubCommentId: positive.nullable().default(null),
})
export const busy = 'Já há uma sincronização em andamento. Tente novamente em instantes.'
export const githubKey = "hashtextextended('nexo:github:' || $1::uuid::text, 0)"
export const taskJson = "to_jsonb(t)-'laneKey'"
// Teto das listas devolvidas ao MCP. O restante é lido com task_page.
export const detailLimit = 30
export const queueLimit = 100
export type TrashAction = 'trash' | 'restore' | 'purge'
export type Change = { version: number; actor?: string; confirm?: boolean }
export const change = { version: positive, actor, confirm: z.boolean().optional() }
export const taskChange = z.object({ taskId: uuid, ...change })
export const projectChange = z.object({ projectId: uuid, ...change })

export const receive = z.object({ taskId: uuid, version: positive, agent: person })
export const transfer = receive.extend({
  actor,
  toAgent: person,
  handoff: z.string().trim().min(1).max(4000),
})
export const briefInput = z.object({ projectId: uuid, agent: person, taskId: uuid.optional() })

export function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    fail(400, 'Valor inválido em ' + (issue.path.join('.') || 'dados') + '.')
  }
  return parsed.data
}
