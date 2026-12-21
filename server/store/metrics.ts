import type { Pool } from 'pg'
import { z } from 'zod'
import { fail } from '../management.js'
import { uuid, parse } from '../store-schemas.js'
import { originOf } from '../client-env.js'
import { providerFor, sessionActive, Metrics } from '../store-support.js'

export async function metrics(
  pool: Pool,
  input: { projectId: string; timeZone?: string; days?: number },
): Promise<Metrics> {
  const { projectId, timeZone, days } = parse(
    z.object({
      projectId: uuid,
      // Fuso IANA de quem consulta. Sem ele, vale o fuso do processo do Nexo (TZ).
      timeZone: z
        .string()
        .max(64)
        .refine((zone) => {
          try {
            new Intl.DateTimeFormat('en', { timeZone: zone })
            return true
          } catch {
            return false
          }
        })
        .default(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
      days: z.number().int().min(7).max(90).default(14),
    }),
    input,
  )
  type Row = Metrics & {
    usage: (Metrics['usage'][number] & { client: string })[]
    byOrigin: (Metrics['byOrigin'][number] & { client: string; environment: string | null })[]
  }
  const query = pool.query<Row>(
    `
    WITH moves AS (
      -- Cada mudança de etapa vale até a próxima da mesma tarefa.
      SELECT a."taskId",a."toStatus" AS stage,a."fromStatus" AS source,a."createdAt" AS at,
        lead(a."createdAt") OVER (PARTITION BY a."taskId" ORDER BY a."createdAt",a.id) AS until
      FROM nexo_activity a JOIN nexo_tasks t ON t.id=a."taskId"
      WHERE a."projectId"=$1 AND a."toStatus" IS NOT NULL AND t."deletedAt" IS NULL
    ), spent AS (
      -- Horas de cada tarefa por etapa, só de passagens já encerradas.
      SELECT "taskId",
        sum(extract(epoch FROM until-at)) FILTER (WHERE stage='todo')/3600 AS todo,
        sum(extract(epoch FROM until-at)) FILTER (WHERE stage='doing')/3600 AS doing,
        sum(extract(epoch FROM until-at)) FILTER (WHERE stage='review')/3600 AS review
      FROM moves WHERE until IS NOT NULL GROUP BY "taskId"
    ), tasks AS (
      SELECT t.id,number,title,status,priority,assignee,"dueDate","completedAt","startedAt","createdAt",steps,"columnId",
        "completedBy","reopenCount",
        ("completedAt" AT TIME ZONE $2)::date AS completed,
        -- Ciclo: tempo em andamento e em revisão somado pelas passagens, para que
        -- retomadas e reaberturas contem todo o trabalho e nada do intervalo parado.
        -- Tarefas anteriores ao registro de etapas usam início e conclusão.
        CASE WHEN "completedAt" IS NOT NULL THEN COALESCE(
          nullif(COALESCE(s.doing,0)+COALESCE(s.review,0),0),
          extract(epoch FROM "completedAt"-"startedAt")/3600) END AS cycle
      FROM nexo_tasks t LEFT JOIN spent s ON s."taskId"=t.id WHERE "projectId"=$1 AND "deletedAt" IS NULL
    ), calendar AS (
      SELECT (now() AT TIME ZONE $2)::date - n AS day
      FROM generate_series($3::int-1,0,-1) AS n
    ), stats AS (
      SELECT count(*)::int AS total,
        json_build_object(
          'todo',count(*) FILTER (WHERE status='todo'),
          'doing',count(*) FILTER (WHERE status='doing'),
          'review',count(*) FILTER (WHERE status='review'),
          'done',count(*) FILTER (WHERE status='done')
        ) AS "byStatus",
        json_build_object(
          'urgent',count(*) FILTER (WHERE priority='urgent'),
          'high',count(*) FILTER (WHERE priority='high'),
          'medium',count(*) FILTER (WHERE priority='medium'),
          'low',count(*) FILTER (WHERE priority='low')
        ) AS "byPriority",
        COALESCE(round(100.0 * count("completedAt")/nullif(count(*),0)),0)::int AS "completionRate",
        (count(*) FILTER (WHERE status <> 'done' AND "dueDate" < (SELECT max(day) FROM calendar)))::int AS overdue,
        (count(*) FILTER (WHERE completed >= (SELECT max(day)-6 FROM calendar)))::int AS "completedLast7Days",
        (count(*) FILTER (WHERE completed >= (SELECT min(day) FROM calendar)))::int AS "completedInWindow",
        round(avg(cycle)::numeric,2)::float8 AS "averageCycleHours",
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY cycle))::numeric,2)::float8 AS "medianCycleHours",
        count(cycle)::int AS "cycleSample",
        round(avg(extract(epoch FROM "completedAt"-"createdAt")/3600)::numeric,2)::float8 AS "averageLeadHours",
        COALESCE(sum("reopenCount"),0)::int AS reopened,
        (count(*) FILTER (WHERE status='done' AND steps @> '[{"done":false}]'))::int AS "doneWithOpenSteps"
      FROM tasks
    ), win AS (
      SELECT (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2 AS since
    ), runs AS (
      -- Execuções: sessões com duração. Criar ou comentar abre uma sessão já
      -- encerrada, que não é trabalho. Só entra a parte que cai dentro da janela.
      SELECT s.id,s."taskId",s.agent,s.client,s.environment,s.model,s.usage,
        extract(epoch FROM COALESCE(s."endedAt",s."lastSeenAt")-greatest(s."startedAt",win.since))/3600 AS hours
      FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId" CROSS JOIN win
      WHERE COALESCE(s."endedAt",s."lastSeenAt") > s."startedAt" AND COALESCE(s."endedAt",s."lastSeenAt") > win.since
    )
    SELECT stats.*,
      $3::int AS days,
      (SELECT count(*)::int FROM tasks WHERE status='done' AND cycle IS NULL) AS "doneWithoutStart",
      COALESCE((SELECT json_agg(h ORDER BY h.hours DESC) FROM (
        SELECT agent,count(DISTINCT "taskId")::int AS tasks,count(*)::int AS sessions,
          round(sum(hours)::numeric,2)::float8 AS hours,
          round(sum((usage->>'costUsd')::numeric),6)::float8 AS "costUsd"
        FROM runs GROUP BY agent
      ) h),'[]') AS "agentHours",
      COALESCE((SELECT json_agg(h) FROM (
        SELECT client,environment,count(DISTINCT "taskId")::int AS tasks,count(*)::int AS sessions,
          round(sum(hours)::numeric,2)::float8 AS hours
        FROM runs GROUP BY client,environment
      ) h),'[]') AS "byOrigin",
      COALESCE((SELECT json_agg(h ORDER BY h.hours DESC) FROM (
        SELECT model,count(DISTINCT "taskId")::int AS tasks,count(*)::int AS sessions,
          round(sum(hours)::numeric,2)::float8 AS hours
        FROM runs GROUP BY model
      ) h),'[]') AS "byModel",
      (SELECT json_build_object('sessions',count(*),'withUsage',count(usage)) FROM runs) AS "usageCoverage",
      (SELECT json_build_object(
          'todo',round(avg(todo)::numeric,2)::float8,
          'doing',round(avg(doing)::numeric,2)::float8,
          'review',round(avg(review)::numeric,2)::float8,
          'sample',count(*)) FROM spent) AS "stageHours",
      (SELECT json_build_object(
          -- Retrabalho: a tarefa voltou para andamento depois de revisão ou conclusão.
          'returns',count(*) FILTER (WHERE source IN ('review','done')),
          'tasks',count(DISTINCT "taskId") FILTER (WHERE source IN ('review','done')))
        FROM moves CROSS JOIN win WHERE stage IN ('doing','todo') AND at >= win.since) AS rework,
      (SELECT json_build_object(
          'handoffs',count(*) FILTER (WHERE "eventKind"='handoff'),
          'returns',count(*) FILTER (WHERE "eventKind"='return'),
          'acceptHours',round((avg(wait) FILTER (WHERE "eventKind"='handoff' AND next='accept'))::numeric,2)::float8)
        FROM (SELECT "eventKind",
            extract(epoch FROM lead("createdAt") OVER w-"createdAt")/3600 AS wait,
            lead("eventKind") OVER w AS next
          FROM nexo_activity WHERE "projectId"=$1 AND "eventKind" IN ('handoff','return','accept')
            AND "createdAt" >= (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2
          WINDOW w AS (PARTITION BY "taskId" ORDER BY "createdAt")) x
      ) AS transfers,
      (SELECT round((avg(extract(epoch FROM until-at))/3600)::numeric,2)::float8 FROM moves WHERE stage='review') AS "averageReviewHours",
      (SELECT count(*)::int FROM tasks t WHERE status<>'done' AND EXISTS (
        SELECT 1 FROM nexo_tasks dep JOIN nexo_tasks me ON me.id=t.id
        WHERE dep.id=ANY(me."dependsOn") AND (dep.status<>'done' OR dep."deletedAt" IS NOT NULL))) AS blocked,
      (SELECT count(*)::int FROM nexo_agents WHERE "projectId"=$1) AS agents,
      (SELECT count(*)::int FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId" WHERE ${sessionActive}) AS "activeSessions",
      (SELECT COALESCE(sum(jsonb_array_length(steps)),0)::int FROM tasks) AS "totalSteps",
      (SELECT count(*)::int FROM tasks CROSS JOIN LATERAL jsonb_array_elements(steps) AS step WHERE step->>'done'='true') AS "doneSteps",
      (SELECT json_agg(d ORDER BY date) FROM (
        SELECT day AS date,
          (SELECT count(*) FROM tasks WHERE completed=day)::int AS completed,
          (SELECT count(*) FROM tasks WHERE ("createdAt" AT TIME ZONE $2)::date=day)::int AS created
        FROM calendar
      ) d) AS daily,
      COALESCE((SELECT json_object_agg(lane,n) FROM (
        SELECT COALESCE("columnId",status) AS lane,count(*)::int AS n FROM tasks GROUP BY 1
      ) l),'{}') AS "byColumn",
      COALESCE((SELECT json_agg(a) FROM (
        -- Entregas contam para quem era responsável ao concluir; o aberto, para o atual.
        SELECT who AS assignee,count(*)::int AS total,count(*) FILTER (WHERE status='done')::int AS done
        FROM (SELECT CASE WHEN status='done' THEN COALESCE("completedBy",assignee) ELSE assignee END AS who,status FROM tasks) x
        GROUP BY who ORDER BY total DESC,who
      ) a),'[]') AS "byAssignee",
      COALESCE((SELECT json_agg(u) FROM (
        -- Uso informado pelas execuções iniciadas na janela, por cliente e modelo.
        SELECT s.client,m->>'model' AS model,count(DISTINCT s.id)::int AS sessions,count(DISTINCT s."taskId")::int AS tasks,
          sum((m->>'inputTokens')::bigint)::float8 AS "inputTokens",
          sum((m->>'outputTokens')::bigint)::float8 AS "outputTokens",
          sum((m->>'cacheReadTokens')::bigint)::float8 AS "cacheReadTokens",
          sum((m->>'cacheWriteTokens')::bigint)::float8 AS "cacheWriteTokens",
          round(sum((m->>'costUsd')::numeric),6)::float8 AS "costUsd"
        FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId"
          CROSS JOIN LATERAL jsonb_array_elements(s.usage->'models') m
        WHERE s."startedAt" >= (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2
        GROUP BY s.client,m->>'model'
      ) u),'[]') AS usage,
      COALESCE((SELECT json_agg(u) FROM (
        SELECT t.id AS "taskId",t.number,t.title,count(*)::int AS sessions,
          sum((s.usage->>'inputTokens')::bigint)::float8 AS "inputTokens",
          sum((s.usage->>'outputTokens')::bigint)::float8 AS "outputTokens",
          sum((s.usage->>'cacheReadTokens')::bigint)::float8 AS "cacheReadTokens",
          sum((s.usage->>'cacheWriteTokens')::bigint)::float8 AS "cacheWriteTokens",
          round(sum((s.usage->>'costUsd')::numeric),6)::float8 AS "costUsd"
        FROM nexo_sessions s JOIN tasks t ON t.id=s."taskId"
        WHERE s.usage IS NOT NULL AND s."startedAt" >= (SELECT min(day) FROM calendar)::timestamp AT TIME ZONE $2
        GROUP BY t.id,t.number,t.title
        ORDER BY "costUsd" DESC NULLS LAST,sum((s.usage->>'outputTokens')::bigint) DESC LIMIT 10
      ) u),'[]') AS "usageByTask"
    FROM stats WHERE EXISTS (SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)`,
    [projectId, timeZone, days],
  )
  // O Node e o PostgreSQL têm listas de fusos distintas: um nome aceito aqui
  // e recusado lá é erro de entrada, não falha do servidor.
  const { rows } = await query.catch((error: { code?: string }) =>
    error.code === '22023' ? fail(400, 'Fuso horário desconhecido: ' + timeZone) : Promise.reject(error),
  )
  const found = rows[0] ?? fail(404, 'Projeto não encontrado.')
  // O cliente MCP vira provedor aqui; clientes do mesmo provedor somam na mesma linha.
  const usage = new Map<string, Metrics['usage'][number]>()
  for (const { client, ...row } of found.usage) {
    const provider = providerFor(client) === 'Outro' ? client : providerFor(client)
    const key = provider + '\n' + row.model
    const total = usage.get(key)
    if (!total) usage.set(key, { ...row, provider })
    else {
      for (const field of [
        'sessions',
        'inputTokens',
        'outputTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
      ] as const)
        total[field] += row[field]
      // Tarefas de clientes distintos do mesmo provedor podem se repetir: fica o maior, sem inflar.
      total.tasks = Math.max(total.tasks, row.tasks)
      if (row.costUsd !== null) total.costUsd = Math.round(((total.costUsd ?? 0) + row.costUsd) * 1e6) / 1e6
    }
  }
  // A origem segue a mesma regra da sessão: ambiente específico, depois o app do cliente.
  const origins = new Map<string, Metrics['byOrigin'][number]>()
  for (const { client, environment, ...row } of found.byOrigin) {
    const origin = originOf(client, environment ?? undefined) ?? client
    const total = origins.get(origin)
    if (!total) origins.set(origin, { ...row, origin })
    else {
      total.sessions += row.sessions
      total.tasks = Math.max(total.tasks, row.tasks)
      total.hours = Math.round((total.hours + row.hours) * 100) / 100
    }
  }
  return {
    ...found,
    byOrigin: [...origins.values()].sort((a, b) => b.hours - a.hours),
    usage: [...usage.values()].sort(
      (a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.outputTokens - a.outputTokens,
    ),
  }
}
