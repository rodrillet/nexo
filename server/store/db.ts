import type { Pool, PoolClient } from 'pg'
import { fail } from '../management.js'
import { taskJson } from '../store-schemas.js'
import { one } from '../store-support.js'
import type { Task } from '../types.js'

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

/** Executa work numa transação e traduz violações de restrição em erros de entrada. */
export async function transaction<T>(pool: Pool, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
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

/** Lê a tarefa completa (inclusive na lixeira) dentro da transação. */
export async function loadTask(c: PoolClient, id: string): Promise<Task> {
  return (await one<{ old: Task }>(c, `SELECT ${taskJson} AS old FROM nexo_tasks t WHERE id=$1`, [id])).old
}
