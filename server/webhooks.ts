import { createHmac, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { applyMigration } from './migrations.js'

// Webhooks de saída. Cada atividade gravada em nexo_activity entra numa fila
// (outbox) pela trigger, na mesma transação da mudança. O despachante envia
// em segundo plano, assina com HMAC-SHA256 e tenta de novo com espera crescente.
const schema = `
CREATE TABLE IF NOT EXISTS nexo_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  url text NOT NULL CHECK (url ~ '^https://'),
  secret text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("projectId",url)
);
CREATE TABLE IF NOT EXISTS nexo_webhook_deliveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "webhookId" uuid NOT NULL REFERENCES nexo_webhooks(id) ON DELETE CASCADE,
  "activityId" uuid NOT NULL REFERENCES nexo_activity(id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0,
  "nextAt" timestamptz NOT NULL DEFAULT now(),
  "deliveredAt" timestamptz,
  status integer,
  error text
);
CREATE INDEX IF NOT EXISTS nexo_webhook_due ON nexo_webhook_deliveries ("nextAt") WHERE "deliveredAt" IS NULL AND attempts < 8;
CREATE OR REPLACE FUNCTION nexo_webhook_enqueue() RETURNS trigger LANGUAGE plpgsql AS $enqueue$
BEGIN
  INSERT INTO nexo_webhook_deliveries ("webhookId","activityId")
    SELECT id,NEW.id FROM nexo_webhooks WHERE "projectId"=NEW."projectId" AND active;
  RETURN NEW;
END $enqueue$;
DROP TRIGGER IF EXISTS nexo_webhook_enqueue ON nexo_activity;
CREATE TRIGGER nexo_webhook_enqueue AFTER INSERT ON nexo_activity
  FOR EACH ROW EXECUTE FUNCTION nexo_webhook_enqueue();
`
export const maxAttempts = 8

export async function migrateWebhooks(pool: Pool) {
  await applyMigration(pool, '004-webhooks', schema)
}

const projectId = z.uuid()
const url = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((u) => !new URL(u).username && !new URL(u).password, 'Use uma URL sem credenciais.')

export async function listWebhooks(pool: Pool, input: unknown) {
  const { projectId: id } = z.object({ projectId }).parse(input)
  const { rows } = await pool.query(
    `SELECT w.id,w.url,w.active,w."createdAt",
       (SELECT count(*)::int FROM nexo_webhook_deliveries d WHERE d."webhookId"=w.id AND d."deliveredAt" IS NULL AND d.attempts < $2) AS pending,
       (SELECT count(*)::int FROM nexo_webhook_deliveries d WHERE d."webhookId"=w.id AND d."deliveredAt" IS NULL AND d.attempts >= $2) AS failed,
       (SELECT max("deliveredAt") FROM nexo_webhook_deliveries d WHERE d."webhookId"=w.id) AS "lastDeliveredAt"
     FROM nexo_webhooks w WHERE w."projectId"=$1 ORDER BY w."createdAt"`,
    [id, maxAttempts],
  )
  return rows
}

/** Cadastra o destino e devolve o segredo uma única vez. */
export async function addWebhook(pool: Pool, input: unknown) {
  const data = z.object({ projectId, url }).strict().parse(input)
  const secret = 'whsec_' + randomBytes(24).toString('hex')
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO nexo_webhooks ("projectId",url,secret) VALUES ($1,$2,$3)
     ON CONFLICT ("projectId",url) DO NOTHING RETURNING id`,
    [data.projectId, data.url, secret],
  )
  if (!rows[0]) throw Object.assign(Error('Esse destino já está cadastrado.'), { status: 409 })
  return { id: rows[0].id, url: data.url, secret }
}

export async function removeWebhook(pool: Pool, input: unknown) {
  const data = z.object({ projectId, id: z.uuid() }).strict().parse(input)
  const r = await pool.query('DELETE FROM nexo_webhooks WHERE id=$2 AND "projectId"=$1', [
    data.projectId,
    data.id,
  ])
  if (!r.rowCount) throw Object.assign(Error('Webhook não encontrado.'), { status: 404 })
  return { removed: true }
}

export function sign(secret: string, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')
}

/** Envia um lote de entregas vencidas. Vários processos podem rodar juntos: SKIP LOCKED evita duplicar. */
export async function deliverDue(pool: Pool, batch = 5) {
  const c = await pool.connect()
  let sent = 0
  try {
    await c.query('BEGIN')
    const { rows } = await c.query<{
      id: string
      url: string
      secret: string
      attempts: number
      payload: unknown
    }>(
      `SELECT d.id,w.url,w.secret,d.attempts,
         json_build_object('event','activity','projectId',a."projectId",'activity',to_jsonb(a)) AS payload
       FROM nexo_webhook_deliveries d
       JOIN nexo_webhooks w ON w.id=d."webhookId" AND w.active
       JOIN nexo_activity a ON a.id=d."activityId"
       WHERE d."deliveredAt" IS NULL AND d.attempts < $1 AND d."nextAt" <= now()
       ORDER BY d.id LIMIT $2 FOR UPDATE OF d SKIP LOCKED`,
      [maxAttempts, batch],
    )
    for (const row of rows) {
      const body = JSON.stringify(row.payload)
      let status = 0
      let error: string | null = null
      try {
        const response = await fetch(row.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Nexo-Webhook',
            'X-Nexo-Delivery': String(row.id),
            'X-Nexo-Signature-256': sign(row.secret, body),
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        })
        status = response.status
        await response.body?.cancel().catch(() => {})
      } catch (e) {
        error = (e as Error).name === 'TimeoutError' ? 'Tempo esgotado' : 'Falha de conexão'
      }
      const ok = status >= 200 && status < 300
      if (ok) sent++
      // Espera crescente: 1, 2, 4… minutos até maxAttempts tentativas.
      await c.query(
        `UPDATE nexo_webhook_deliveries SET attempts=attempts+1,status=$2,error=$3,
           "deliveredAt"=CASE WHEN $4 THEN now() END,
           "nextAt"=now()+make_interval(mins => power(2,attempts)::int)
         WHERE id=$1`,
        [row.id, status || null, ok ? null : (error ?? 'HTTP ' + status), ok],
      )
    }
    await c.query('COMMIT')
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
  return sent
}

export function startWebhooks(pool: Pool, every = 10000) {
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      await deliverDue(pool)
    } catch {
      /* Banco indisponível: a fila espera a próxima rodada. */
    } finally {
      busy = false
    }
  }, every)
  timer.unref()
  return () => clearInterval(timer)
}
