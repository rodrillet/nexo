import type { DB } from './connection.js'

type Service = { online: boolean; latencyMs: number | null; uptimeSeconds: number | null }
type Remote = { online: boolean; url: string; checkedAt: string; uptimeSeconds: number; redis: Service }
type Backup = {
  checkedAt: string
  validAt: string | null
  bytes: number | null
  lastAttemptOk: boolean
  /** Sem cópia verificada nas últimas 26 horas: a rotina diária atrasou ou parou. */
  stale: boolean
}
export type Health = {
  backup: Backup | null
  checkedAt: string
  uptimeSeconds: number
  localMcp: boolean
  postgres: Service & { version: string | null }
  remote: Remote | null
  /** Falhas de leitura parciais; antes eram descartadas e pareciam ausência de dado. */
  errors: string[]
}

// A única origem de horário para a validade do sinal é o próprio PostgreSQL.
export async function health(db?: Pick<DB, 'pool'>, mcpUrl?: string): Promise<Health> {
  const result: Health = {
    checkedAt: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    localMcp: !!mcpUrl,
    postgres: { online: false, latencyMs: null, uptimeSeconds: null, version: null },
    remote: null,
    backup: null,
    errors: [],
  }
  if (!db) return result
  try {
    const start = performance.now()
    const {
      rows: [row],
    } = await db.pool.query(`
      SELECT current_setting('server_version') AS version,
        floor(extract(epoch FROM clock_timestamp()-pg_postmaster_start_time()))::int AS age,
        to_regclass('nexo_service_health') IS NOT NULL AS monitored,
        to_regclass('nexo_backup_health') IS NOT NULL AS backups`)
    result.postgres = {
      online: true,
      latencyMs: Math.round(performance.now() - start),
      uptimeSeconds: row.age,
      version: row.version,
    }
    if (row.monitored) {
      const {
        rows: [status],
      } = await db.pool.query(`
        SELECT url,checked_at,uptime,redis_online,redis_latency,redis_uptime,
               checked_at>clock_timestamp()-interval '45 seconds' AS online
        FROM nexo_service_health WHERE singleton=true`)
      if (status)
        result.remote = {
          url: status.url,
          online: status.online && status.redis_online,
          checkedAt: status.checked_at.toISOString(),
          uptimeSeconds: status.uptime,
          redis: {
            online: status.online && status.redis_online,
            latencyMs: status.online ? status.redis_latency : null,
            uptimeSeconds: status.online ? status.redis_uptime : null,
          },
        }
    }
    if (row.backups) {
      const {
        rows: [copy],
      } = await db.pool.query(
        `SELECT checked_at, valid_at, bytes, last_attempt_ok,
          valid_at IS NULL OR valid_at<clock_timestamp()-interval '26 hours' AS stale
        FROM nexo_backup_health WHERE singleton`,
      )
      if (copy)
        result.backup = {
          checkedAt: copy.checked_at.toISOString(),
          validAt: copy.valid_at?.toISOString() ?? null,
          bytes: copy.bytes === null ? null : Number(copy.bytes),
          lastAttemptOk: copy.last_attempt_ok,
          stale: copy.stale,
        }
    }
  } catch (error) {
    // Uma indisponibilidade parcial mantém os resultados já obtidos e aparece na tela.
    result.errors.push(error instanceof Error ? error.message : String(error))
  }
  return result
}

export async function startMonitor(db: DB, url: string, readRedis: () => Promise<Service>) {
  await db.pool.query(`CREATE TABLE IF NOT EXISTS nexo_service_health(
  singleton boolean PRIMARY KEY CHECK(singleton),
  url text NOT NULL, checked_at timestamptz NOT NULL, uptime integer NOT NULL,
  redis_online boolean NOT NULL, redis_latency integer, redis_uptime integer
 )`)
  let stopped = false,
    checking = false,
    healthyUntil = 0
  const check = async () => {
    if (stopped || checking) return
    checking = true
    try {
      const redis = await readRedis().catch(() => ({ online: false, latencyMs: null, uptimeSeconds: null }))
      if (stopped) return
      await db.pool.query(
        `INSERT INTO nexo_service_health VALUES (true,$1,clock_timestamp(),$2,$3,$4,$5)
       ON CONFLICT (singleton) DO UPDATE SET url=EXCLUDED.url,checked_at=EXCLUDED.checked_at,
       uptime=EXCLUDED.uptime,redis_online=EXCLUDED.redis_online,redis_latency=EXCLUDED.redis_latency,
       redis_uptime=EXCLUDED.redis_uptime`,
        [url, Math.floor(process.uptime()), redis.online, redis.latencyMs, redis.uptimeSeconds],
      )
      healthyUntil = redis.online ? Date.now() + 45000 : 0
    } catch {
      healthyUntil = 0
    } finally {
      checking = false
    }
  }
  await check()
  const timer = setInterval(check, 15000)
  timer.unref()
  return {
    ready: () => !stopped && Date.now() < healthyUntil,
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
