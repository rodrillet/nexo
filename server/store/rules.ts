import type { Pool } from 'pg'
import { z } from 'zod'
import { fail } from '../management.js'
import { actor as actorName, parse, uuid } from '../store-schemas.js'
import { lockProject, mcpActor, one, record } from '../store-support.js'
import type { Rule } from '../types.js'
import { transaction } from './db.js'

// Regras entram em todo brief: a lista fica curta para caber no contexto do agente.
export const ruleLimit = 30
export const ruleLength = 280
const body = z
  .string()
  .trim()
  .min(1)
  .max(ruleLength)
  .refine((text) => !/[\x00-\x1f\x7f]/.test(text), 'A regra ocupa uma linha.')

export async function addRule(
  pool: Pool,
  input: { projectId: string; body: string; actor?: string },
): Promise<Rule> {
  const data = parse(z.object({ projectId: uuid, body, actor: actorName }), input)
  return transaction(pool, async (c) => {
    // O bloqueio do projeto serializa inclusões: o limite e a duplicata valem entre sessões.
    await lockProject(c, data)
    const { rows } = await c.query<Rule>(
      `SELECT * FROM nexo_rules WHERE "projectId"=$1 ORDER BY "createdAt",id`,
      [data.projectId],
    )
    const same = rows.find((r) => r.body.toLowerCase() === data.body.toLowerCase())
    if (same) return same
    if (rows.length >= ruleLimit)
      fail(409, `O projeto já tem ${ruleLimit} regras. Remova uma antes de adicionar.`)
    const author = mcpActor(data.actor)
    const rule = await one<Rule>(
      c,
      `INSERT INTO nexo_rules ("projectId",body,author) VALUES ($1,$2,$3) RETURNING *`,
      [data.projectId, data.body, author],
    )
    await record(c, data.projectId, author, 'adicionou a regra: ' + data.body)
    return rule
  })
}

export async function removeRule(
  pool: Pool,
  input: { projectId: string; ruleId: string; actor?: string },
): Promise<Rule> {
  const data = parse(z.object({ projectId: uuid, ruleId: uuid, actor: actorName }), input)
  return transaction(pool, async (c) => {
    await lockProject(c, data)
    const { rows } = await c.query<Rule>(
      `DELETE FROM nexo_rules WHERE id=$1 AND "projectId"=$2 RETURNING *`,
      [data.ruleId, data.projectId],
    )
    const rule = rows[0] ?? fail(404, 'Regra não encontrada neste projeto.')
    await record(c, data.projectId, mcpActor(data.actor), 'removeu a regra: ' + rule.body)
    return rule
  })
}
