import type { Task } from '../server/types'

/** Um passo do desfazer: a chamada que devolve a tarefa ao estado anterior. */
export type UndoStep = { op: 'update_task' | 'restore_task'; taskId: string; version: number; fields: object }

const tracked = ['status', 'columnId', 'assignee', 'priority'] as const
// Campos que acompanham uma mudança rastreada sem torná-la uma edição de conteúdo.
const neutral = new Set(['taskId', 'version', 'actor', 'beforeId', 'completeSteps', 'compact', ...tracked])

/**
 * Mudança inversa de um update_task que só mexe em etapa, posição, responsável
 * ou prioridade. Edições de conteúdo (título, descrição, etapas) não entram:
 * desfazê-las por aqui apagaria texto digitado.
 */
export function inverse(input: Record<string, unknown>, before: Task, lane: Task[]): object | undefined {
  if (Object.keys(input).some((k) => !neutral.has(k))) return
  const fields: Record<string, unknown> = {}
  for (const k of tracked) if (k in input && input[k] !== before[k]) fields[k] = before[k]
  const moved = 'beforeId' in input || 'status' in fields || 'columnId' in fields
  if (moved) {
    // Volta para antes do cartão que vinha logo depois dele na coluna de origem.
    const order = [...lane].sort((a, b) => a.position - b.position)
    const next = order[order.findIndex((t) => t.id === before.id) + 1]
    fields.status = before.status
    fields.columnId = before.columnId
    fields.beforeId = next?.id ?? null
  }
  // Concluir pela interface marca as etapas abertas; desfazer devolve o checklist.
  if (input.completeSteps && before.steps.some((s) => !s.done)) fields.steps = before.steps
  return Object.keys(fields).length ? fields : undefined
}
