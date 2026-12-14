import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { z } from 'zod'
import { profileDirectory } from './admin-permissions.js'
import { columnId, fail } from './management.js'
import type { Store } from './store.js'

// Dados intermediários do editor. Um título vazio e uma etapa ainda sem Enter são válidos.
const id = z.uuid().toLowerCase()
const fields = z.strictObject({
  title: z.string().max(512),
  description: z.string().max(131072),
  labels: z.string().max(131072),
  color: z.string().regex(/^(?:#[0-9a-f]{6})?$/i),
  stage: columnId,
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  agent: z.string().max(120),
  due: z.union([z.literal(''), z.iso.date()]),
  steps: z.array(z.strictObject({ title: z.string().max(512), done: z.boolean() })).max(200),
  draft: z.string().max(512),
  handoff: z.string().max(131072),
  deps: z.array(id).max(100),
  request: z.string().max(4000),
  interventionMemberId: id.nullable(),
})
const values = { version: z.number().int().positive().nullable(), fields }
const stored = z.strictObject({
  ...values,
  draftId: id,
  revision: id,
  savedAt: z.iso.datetime(),
  submitting: z.boolean(),
})
const address = { projectId: id, taskId: id.nullable() }
const current = { ...address, scope: id, draftId: id, revision: id }
const request = z.discriminatedUnion('op', [
  z.strictObject({ ...address, op: z.literal('draft_read') }),
  z.strictObject({ ...current, op: z.literal('draft_discard') }),
  z.strictObject({ ...current, ...values, op: z.literal('draft_save'), previous: id.nullable() }),
])
const submission = z.strictObject({ ...current, actor: z.string().trim().min(1).max(120) })
export type DraftFields = z.infer<typeof fields>
export type TaskDraft = z.infer<typeof stored>
export type DraftSource = { scope: string; draft: TaskDraft | null }
const scopes = new WeakMap<Pool, string>()
const sending = new Set<string>()

function location(store: Store, args: { projectId: string; taskId: string | null; scope?: string }) {
  const profile = profileDirectory(store.pool)
  if (!profile) fail(403, 'A conexão não possui perfil de rascunhos.')
  // Um editor da página anterior nunca grava no perfil ativado por reconexão.
  const scope = scopes.get(store.pool) ?? randomUUID()
  scopes.set(store.pool, scope)
  if (args.scope && args.scope !== scope) fail(409, 'O perfil de conexão mudou. Reabra o formulário.')
  const dir = join(profile, 'drafts', args.projectId)
  const path = join(dir, (args.taskId ?? 'new') + '.json')
  if (sending.has(path)) fail(409, 'Este rascunho já está sendo enviado.')
  return { dir, path, scope }
}
function read(path: string): TaskDraft | null {
  try {
    return stored.parse(JSON.parse(readFileSync(path, 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    fail(422, 'Não foi possível ler o rascunho local. Confira o arquivo e suas permissões.')
  }
}
function save(dir: string, path: string, data: TaskDraft) {
  const temp = path + '.' + randomUUID()
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    renameSync(temp, path)
  } catch {
    rmSync(temp, { force: true })
    fail(422, 'Falha ao salvar o rascunho no Mac. Confira o espaço e as permissões.')
  }
}
function discard(path: string) {
  try {
    rmSync(path, { force: true })
  } catch {
    fail(422, 'Não foi possível excluir o rascunho local.')
  }
}
// Depois do COMMIT, uma falha local de limpeza não pode transformar um
// sucesso em tentativa de reenvio. Na próxima abertura, a criação será
// reconciliada pela chave e a edição pela versão.
function finish(path: string, draft: TaskDraft) {
  try {
    if (read(path)?.revision === draft.revision) discard(path)
  } catch {}
}
function conflict(): never {
  return fail(409, 'O rascunho mudou em outra janela. Copie as alterações antes de reabrir.')
}
async function committed(store: Store, projectId: string, draftId: string) {
  const result = await store.pool.query('SELECT 1 FROM nexo_tasks WHERE "projectId"=$1 AND id=$2', [
    projectId,
    draftId,
  ])
  return !!result.rowCount
}

export async function draftRequest(store: Store, op: string, raw: unknown) {
  const args = request.parse({ ...z.record(z.string(), z.unknown()).parse(raw), op })
  const { dir, path, scope } = location(store, args)
  let draft = read(path)
  if (args.op === 'draft_read') {
    // A aplicação pode ter encerrado entre o COMMIT e a remoção do arquivo.
    if (!args.taskId && draft?.submitting) {
      const created = await committed(store, args.projectId, draft.draftId)
      if (sending.has(path) || read(path)?.revision !== draft.revision) conflict()
      if (created) {
        discard(path)
        draft = null
      } else {
        draft = { ...draft, submitting: false }
        save(dir, path, draft)
      }
    }
    return { scope, draft } satisfies DraftSource
  }
  if (draft && draft.draftId !== args.draftId) conflict()
  if (args.op === 'draft_discard') {
    if (!draft || draft.revision !== args.revision) conflict()
    discard(path)
    return { ok: true }
  }
  if (!!args.taskId !== !!args.version || (draft && draft.version !== args.version)) conflict()
  // Se a confirmação de gravação se perdeu, repetir a mesma revisão é seguro.
  if (draft?.revision === args.revision) {
    if (JSON.stringify(draft.fields) !== JSON.stringify(args.fields)) conflict()
    return { revision: draft.revision, savedAt: draft.savedAt }
  }
  if ((draft?.revision ?? null) !== args.previous || draft?.submitting) conflict()
  const data: TaskDraft = {
    draftId: args.draftId,
    revision: args.revision,
    version: args.version,
    fields: args.fields,
    savedAt: new Date().toISOString(),
    submitting: false,
  }
  save(dir, path, data)
  return { revision: data.revision, savedAt: data.savedAt }
}

// Somente o serviço privado do desktop chama esta função. O MCP e o portal
// continuam usando as ações normais e não recebem acesso aos arquivos locais.
export async function submitDraft(store: Store, op: 'create_task' | 'update_task', raw: unknown) {
  const args = submission.parse(raw)
  const { dir, path } = location(store, args)
  const draft = read(path)
  if (!draft || draft.draftId !== args.draftId || draft.revision !== args.revision) conflict()
  if ((op === 'update_task') !== !!args.taskId || !!draft.version !== !!args.taskId) conflict()
  const f = draft.fields
  const data = {
    actor: args.actor,
    title: f.title,
    description: f.description,
    priority: f.priority,
    labels: f.labels
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    color: f.color || null,
    assignee: f.agent || null,
    dueDate: f.due || null,
    handoff: f.handoff,
    columnId: f.stage,
    intervention: f.request.trim() || null,
    interventionMemberId: f.request.trim() ? f.interventionMemberId : null,
    dependsOn: f.deps,
    steps:
      f.draft.trim() && f.steps.length < 200 ? [...f.steps, { title: f.draft.trim(), done: false }] : f.steps, // O formulário é humano: escolher a etapa concluída confirma o checklist.
    completeSteps: true,
  }
  sending.add(path)
  try {
    if (args.taskId) {
      if (!(await committed(store, args.projectId, args.taskId))) fail(404, 'Tarefa ausente neste projeto.')
      const result = await store.updateTask({ ...data, taskId: args.taskId, version: draft.version! })
      finish(path, draft)
      return result
    }
    // O UUID do rascunho é a chave de criação. A PK protege até dois processos
    // que tentem reenviar a criação simultaneamente após uma queda.
    if (draft.submitting && (await committed(store, args.projectId, draft.draftId))) {
      finish(path, draft)
      return (await store.getTask({ taskId: draft.draftId })).task
    }
    save(dir, path, { ...draft, submitting: true })
    try {
      const result = await store.createTask({ ...data, projectId: args.projectId }, draft.draftId)
      finish(path, draft)
      return result
    } catch (error) {
      if (await committed(store, args.projectId, draft.draftId)) {
        finish(path, draft)
        return (await store.getTask({ taskId: draft.draftId })).task
      }
      save(dir, path, { ...draft, submitting: false })
      throw error
    }
  } finally {
    sending.delete(path)
  }
}
