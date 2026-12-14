import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

/**
 * Registro de migrações. Cada bloco tem um id estável e roda numa transação
 * com o lock global de migração. Só roda de novo quando o SQL muda (checksum),
 * então uma conexão comum não reaplica o esquema inteiro.
 *
 * Regra: todo SQL registrado aqui é idempotente (IF NOT EXISTS, blocos DO que
 * conferem o estado). Mudanças novas entram como um id novo no fim da lista
 * do módulo dono, nunca editando o significado de um bloco antigo.
 */
export async function applyMigration(db: Pool | PoolClient, id: string, sql: string) {
  const checksum = createHash('sha256').update(sql).digest('hex')
  const own = 'release' in db ? null : await db.connect()
  const c = own ?? (db as PoolClient)
  try {
    if (own) await c.query('BEGIN')
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('nexo:migrate', 0))")
    await c.query(`CREATE TABLE IF NOT EXISTS nexo_schema_migrations (
      id text PRIMARY KEY,
      checksum text NOT NULL,
      "appliedAt" timestamptz NOT NULL DEFAULT now()
    )`)
    const { rows } = await c.query<{ checksum: string }>(
      'SELECT checksum FROM nexo_schema_migrations WHERE id=$1',
      [id],
    )
    if (rows[0]?.checksum !== checksum) {
      await c.query(sql)
      await c.query(
        `INSERT INTO nexo_schema_migrations (id,checksum) VALUES ($1,$2)
         ON CONFLICT (id) DO UPDATE SET checksum=EXCLUDED.checksum,"appliedAt"=now()`,
        [id, checksum],
      )
    }
    if (own) await c.query('COMMIT')
  } catch (error) {
    if (own) await c.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    own?.release()
  }
}
