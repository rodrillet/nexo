import type { Pool } from 'pg'
import { z } from 'zod'
import type { UsageTotal } from '../usage.js'
import { fail, columnOrder, laneOrder } from '../management.js'
import {
  stages,
  type Trash,
  type Session,
  type Activity,
  type Note,
  type Project,
  type Snapshot,
  type Stage,
  type DetailPage,
  type DetailCursor,
  type Task,
} from '../types.js'
import { uuid, person, taskJson, detailLimit, parse } from '../store-schemas.js'
import { activeSql, sessionActive, sessionJson, QueueItem } from '../store-support.js'

/** Padrão ILIKE com %, _ e \\ escapados. */
function like(query: string | undefined) {
  return query === undefined ? null : '%' + query.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
}

export async function readBoard(
  pool: Pool,
  single: boolean,
  projectId?: string,
  summary = false,
): Promise<Snapshot> {
  // One statement gives every list the same MVCC snapshot, even over SSH.
  const id = parse(uuid.optional(), projectId)
  const { rows } = await pool.query<Snapshot>(
    `
    WITH boards AS (
      SELECT id ${summary ? `,ARRAY(SELECT col->>'id' FROM jsonb_array_elements(columns) col) AS lanes` : ''}
      FROM nexo_projects WHERE "deletedAt" IS NULL AND ($1::uuid IS NULL OR id=$1)
      ORDER BY "createdAt",id LIMIT $2
    )
    SELECT
      COALESCE((SELECT json_agg(p ORDER BY p."createdAt",p.id) FROM nexo_projects p WHERE p."deletedAt" IS NULL),'[]') AS projects,
      COALESCE((SELECT json_agg(a ORDER BY a.name) FROM nexo_agents a WHERE a."projectId" IN (SELECT id FROM boards)),'[]') AS agents,
      COALESCE((SELECT json_agg(r ORDER BY r."createdAt",r.id) FROM nexo_rules r WHERE r."projectId" IN (SELECT id FROM boards)),'[]') AS rules,
      COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC)
        FROM nexo_sessions s JOIN nexo_tasks t ON t.id=s."taskId" WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards) ${summary ? ' AND ' + sessionActive : ''}),'[]') AS sessions,
      ${
        summary
          ? `
      COALESCE((SELECT json_agg(t ORDER BY array_position(b.lanes,t."laneKey"),t.position)
        FROM nexo_tasks t JOIN boards b ON b.id=t."projectId" WHERE t."deletedAt" IS NULL),'[]') AS tasks,
      '[]'::json AS notes,
      COALESCE((SELECT json_object_agg(id,n) FROM (
        SELECT t.id,count(*)::int AS n FROM nexo_tasks t JOIN nexo_notes n ON n."taskId"=t.id
        WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)
        GROUP BY t.id) counts),'{}') AS "noteCounts",`
          : `
      COALESCE((SELECT json_agg(${taskJson} ORDER BY t."projectId",${columnOrder},t.position)
        FROM nexo_tasks t WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)),'[]') AS tasks,
      COALESCE((SELECT json_agg(n ORDER BY n."createdAt")
        FROM nexo_notes n JOIN nexo_tasks t ON n."taskId"=t.id
        WHERE t."deletedAt" IS NULL AND t."projectId" IN (SELECT id FROM boards)),'[]') AS notes,`
      }
      COALESCE((SELECT json_agg(a ORDER BY a."createdAt" DESC,a.id DESC) FROM boards b
        CROSS JOIN LATERAL (SELECT * FROM nexo_activity WHERE "projectId"=b.id ORDER BY "createdAt" DESC,id DESC LIMIT 100) a),'[]') AS activity
    WHERE $1::uuid IS NULL OR EXISTS(SELECT 1 FROM boards)
  `,
    [id, single ? 1 : null],
  )
  const snapshot = rows[0] ?? fail(404, 'Projeto não encontrado.')
  if (summary) for (const task of snapshot.tasks) delete (task as Task & { laneKey?: string }).laneKey
  return snapshot
}

// O cursor conserva os microssegundos do PostgreSQL, inclusive em empates.
export async function detailPage(pool: Pool, input: unknown): Promise<DetailPage> {
  const { taskId, tab, cursor, limit } = parse(
    z
      .object({
        taskId: uuid,
        tab: z.enum(['notes', 'sessions', 'history']),
        cursor: z.object({ at: z.iso.datetime({ offset: true }), id: uuid }).nullish(),
        limit: z.number().int().min(1).max(100).default(30),
      })
      .strict(),
    input,
  )
  const history = tab === 'history',
    runs = tab === 'sessions'
  const source = history ? 'nexo_activity' : runs ? 'nexo_sessions' : 'nexo_notes'
  const date = runs ? 'x."startedAt"' : 'x."createdAt"'
  const page = await pool.query<{
    item: DetailPage['items'][number]
    linked: Session | null
    position: DetailCursor
  }>(
    `
    SELECT ${history ? `to_jsonb(x)||jsonb_build_object('previousHandoff',h.body)` : runs ? `to_jsonb(x)||jsonb_build_object('active',${activeSql('x')})` : 'to_jsonb(x)'} AS item,
    ${history ? `CASE WHEN s.id IS NOT NULL THEN ${sessionJson} END` : 'NULL'} AS linked,
    json_build_object('at',${date},'id',x.id) AS position
    FROM ${source} x
    ${history ? 'LEFT JOIN nexo_handoffs h ON h."activityId"=x.id LEFT JOIN nexo_sessions s ON s.id=x."sessionId"' : ''}
    WHERE x."taskId"=$1 AND EXISTS(SELECT 1 FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
    WHERE t.id=$1 AND t."deletedAt" IS NULL AND p."deletedAt" IS NULL)
    ${cursor ? `AND (${date},x.id)<($3::timestamptz,$4::uuid)` : ''}
    ORDER BY ${date} DESC,x.id DESC LIMIT $2`,
    [taskId, limit + 1, ...(cursor ? [cursor.at, cursor.id] : [])],
  )
  const rows = page.rows.slice(0, limit)
  return {
    items: rows.map((r) => r.item),
    sessions: [
      ...new Map(rows.flatMap((r) => (r.linked ? [[r.linked.id, r.linked] as const] : []))).values(),
    ],
    next: page.rows.length > limit ? rows[limit - 1].position : null,
  }
}

export async function listProjects(pool: Pool): Promise<Project[]> {
  const { rows } = await pool.query<{ project: Project }>(
    'SELECT to_jsonb(p) AS project FROM nexo_projects p WHERE "deletedAt" IS NULL ORDER BY "createdAt",id',
  )
  return rows.map((r) => r.project)
}

export async function listTasks(
  pool: Pool,
  input: {
    projectId: string
    status?: Stage
    assignee?: string
    needsIntervention?: boolean
    labels?: string[]
    dueBefore?: string
    query?: string
    limit?: number
    offset?: number
  },
): Promise<
  (QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent' | 'labels'>)[]
> {
  const { projectId, status, assignee, needsIntervention, labels, dueBefore, query, limit, offset } = parse(
    z.object({
      projectId: uuid,
      status: z.enum(stages).optional(),
      assignee: person.optional(),
      needsIntervention: z.boolean().optional(),
      labels: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
      dueBefore: z.iso.date().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(500).default(200),
      offset: z.number().int().min(0).max(100000).default(0),
    }),
    input,
  )
  const { rows } = await pool.query<
    QueueItem & Pick<Task, 'dueDate' | 'timerStartedAt' | 'elapsedSeconds' | 'lastAgent' | 'labels'>
  >(
    `
    SELECT id,number,title,status,position,assignee,priority,version,to_char("dueDate",'YYYY-MM-DD') AS "dueDate"
    ,"columnId",intervention,"interventionMemberId",locked,"dependsOn","handoffFrom","handoffPending","lastAgent",to_jsonb("timerStartedAt") AS "timerStartedAt","elapsedSeconds",labels
    FROM nexo_tasks t WHERE "projectId"=$1 AND "deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL)
    AND ($2::text IS NULL OR status=$2) AND ($3::text IS NULL OR assignee=$3)
    AND ($4::boolean IS NULL OR (intervention IS NOT NULL)=$4)
    AND ($5::text[] IS NULL OR labels && $5::text[])
    AND ($6::date IS NULL OR "dueDate" < $6::date)
    AND ($7::text IS NULL OR title ILIKE $7 OR description ILIKE $7)
    ORDER BY ${laneOrder('$1')},position LIMIT $8 OFFSET $9`,
    [
      projectId,
      status,
      assignee,
      needsIntervention,
      labels ?? null,
      dueBefore ?? null,
      like(query),
      limit,
      offset,
    ],
  )
  return rows
}

/** Busca textual em título, descrição, handoff e notas, num projeto ou em todos. */
export async function searchTasks(pool: Pool, input: { query: string; projectId?: string; limit?: number }) {
  const { query, projectId, limit } = parse(
    z.object({
      query: z.string().trim().min(2).max(200),
      projectId: uuid.optional(),
      limit: z.number().int().min(1).max(100).default(30),
    }),
    input,
  )
  const { rows } = await pool.query<{
    id: string
    projectId: string
    key: string
    number: number
    title: string
    status: Stage
    match: 'title' | 'description' | 'handoff' | 'note'
  }>(
    `
    SELECT t.id,t."projectId",p.key,t.number,t.title,t.status,
      CASE WHEN t.title ILIKE $1 THEN 'title' WHEN t.description ILIKE $1 THEN 'description'
        WHEN t.handoff ILIKE $1 THEN 'handoff' ELSE 'note' END AS match
    FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
    WHERE t."deletedAt" IS NULL AND p."deletedAt" IS NULL AND ($2::uuid IS NULL OR t."projectId"=$2)
      AND (t.title ILIKE $1 OR t.description ILIKE $1 OR t.handoff ILIKE $1
        OR EXISTS(SELECT 1 FROM nexo_notes n WHERE n."taskId"=t.id AND n.body ILIKE $1))
    ORDER BY (t.title ILIKE $1) DESC,(t.status='done'),t."updatedAt" DESC LIMIT $3`,
    [like(query), projectId ?? null, limit],
  )
  return rows
}

/** Dependências de uma tarefa e quem depende dela. */
export async function taskLinks(pool: Pool, input: { taskId: string }) {
  const { taskId } = parse(z.object({ taskId: uuid }), input)
  const { rows } = await pool.query<{ blockers: QueueItem[]; dependents: QueueItem[] }>(
    `
    SELECT
      COALESCE((SELECT json_agg(json_build_object('id',d.id,'number',d.number,'title',d.title,'status',d.status) ORDER BY d.number)
        FROM nexo_tasks d WHERE d.id=ANY(t."dependsOn") AND d."deletedAt" IS NULL),'[]') AS blockers,
      COALESCE((SELECT json_agg(json_build_object('id',d.id,'number',d.number,'title',d.title,'status',d.status) ORDER BY d.number)
        FROM nexo_tasks d WHERE t.id=ANY(d."dependsOn") AND d."deletedAt" IS NULL),'[]') AS dependents
    FROM nexo_tasks t WHERE t.id=$1 AND t."deletedAt" IS NULL`,
    [taskId],
  )
  return rows[0] ?? fail(404, 'Tarefa não encontrada.')
}

/** Atividade do projeto do mais recente ao mais antigo, por cursor (createdAt, id). */
export async function activityPage(pool: Pool, input: unknown) {
  const { projectId, cursor, limit } = parse(
    z.object({
      projectId: uuid,
      cursor: z.object({ at: z.iso.datetime({ offset: true }), id: uuid }).nullish(),
      limit: z.number().int().min(1).max(500).default(200),
    }),
    input,
  )
  const { rows } = await pool.query<{ a: Activity }>(
    `SELECT to_jsonb(a) AS a FROM nexo_activity a WHERE "projectId"=$1
     ${cursor ? 'AND ("createdAt",id) < ($3::timestamptz,$4::uuid)' : ''}
     ORDER BY "createdAt" DESC,id DESC LIMIT $2`,
    [projectId, limit + 1, ...(cursor ? [cursor.at, cursor.id] : [])],
  )
  const items = rows.slice(0, limit).map((r) => r.a)
  const last = items.at(-1)
  return { items, next: rows.length > limit && last ? { at: last.createdAt, id: last.id } : null }
}

/** Etiquetas em uso no projeto, com cor e contagem. */
export async function listLabels(pool: Pool, input: { projectId: string }) {
  const { projectId } = parse(z.object({ projectId: uuid }), input)
  const { rows } = await pool.query<{ name: string; color: string | null; tasks: number }>(
    `
    WITH used AS (
      SELECT label,count(*)::int AS tasks FROM nexo_tasks t, unnest(t.labels) label
      WHERE t."projectId"=$1 AND t."deletedAt" IS NULL GROUP BY label
    ), known AS (
      SELECT k.label FROM nexo_projects p, jsonb_object_keys(p."labelColors") AS k(label) WHERE p.id=$1
    )
    SELECT l.label AS name,p."labelColors"->>l.label AS color,coalesce(u.tasks,0) AS tasks
    FROM (SELECT label FROM used UNION SELECT label FROM known) l
    LEFT JOIN used u ON u.label=l.label CROSS JOIN nexo_projects p WHERE p.id=$1 AND p."deletedAt" IS NULL
    ORDER BY tasks DESC,name`,
    [projectId],
  )
  return rows
}

/** Visão do portal de convidados: só os campos expostos e os comentários, numa consulta. */
export async function guestBoard(pool: Pool, projectId: string) {
  parse(uuid, projectId)
  const { rows } = await pool.query<{
    project: Pick<Project, 'id' | 'key' | 'name' | 'description' | 'columns' | 'locked'> | null
    tasks: Pick<
      Task,
      | 'id'
      | 'number'
      | 'title'
      | 'description'
      | 'handoff'
      | 'steps'
      | 'status'
      | 'columnId'
      | 'locked'
      | 'version'
      | 'assignee'
      | 'interventionMemberId'
      | 'intervention'
    >[]
    notes: Pick<Note, 'id' | 'taskId' | 'author' | 'body' | 'kind'>[]
  }>(
    `
    SELECT
      (SELECT json_build_object('id',id,'key',key,'name',name,'description',description,'columns',columns,'locked',locked)
        FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) AS project,
      COALESCE((SELECT json_agg(json_build_object('id',t.id,'number',t.number,'title',t.title,'description',t.description,
        'handoff',t.handoff,'steps',t.steps,'status',t.status,'columnId',t."columnId",'locked',t.locked,'version',t.version,
        'assignee',t.assignee,'interventionMemberId',t."interventionMemberId",'intervention',t.intervention)
        ORDER BY ${laneOrder('$1')},t.position)
        FROM nexo_tasks t WHERE t."projectId"=$1 AND t."deletedAt" IS NULL),'[]') AS tasks,
      COALESCE((SELECT json_agg(json_build_object('id',n.id,'taskId',n."taskId",'author',n.author,'body',n.body,'kind',n.kind)
        ORDER BY n."createdAt") FROM (SELECT n.* FROM nexo_notes n JOIN nexo_tasks t ON t.id=n."taskId"
        WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND n.kind='comment'
        ORDER BY n."createdAt" DESC LIMIT 2000) n),'[]') AS notes`,
    [projectId],
  )
  return rows[0]
}

export async function getTask(pool: Pool, input: { taskId: string }) {
  const { taskId } = parse(z.object({ taskId: uuid }), input)
  const { rows } = await pool.query<{
    task: Task
    notes: Note[]
    activity: Activity[]
    sessions: Session[]
    totals: { notes: number; activity: number; sessions: number; usage: UsageTotal | null }
  }>(
    `
    SELECT ${taskJson} AS task,
      COALESCE((SELECT json_agg(${sessionJson} ORDER BY s."lastSeenAt" DESC) FROM (SELECT * FROM nexo_sessions
        WHERE "taskId"=$1 ORDER BY "lastSeenAt" DESC LIMIT ${detailLimit}) s),'[]') AS sessions,
      COALESCE((SELECT json_agg(n ORDER BY n."createdAt") FROM (SELECT * FROM nexo_notes WHERE "taskId"=$1
        ORDER BY "createdAt" DESC LIMIT ${detailLimit}) n),'[]') AS notes,
      COALESCE((SELECT json_agg(to_jsonb(a) || jsonb_build_object('previousHandoff',left(h.body,300)) ORDER BY a."createdAt" DESC)
        FROM (SELECT * FROM nexo_activity WHERE "taskId"=$1 ORDER BY "createdAt" DESC LIMIT ${detailLimit}) a
        LEFT JOIN nexo_handoffs h ON h."activityId"=a.id),'[]') AS activity,
      json_build_object(
        'notes',(SELECT count(*) FROM nexo_notes WHERE "taskId"=$1),
        'activity',(SELECT count(*) FROM nexo_activity WHERE "taskId"=$1),
        'sessions',(SELECT count(*) FROM nexo_sessions WHERE "taskId"=$1),
        'usage',(SELECT CASE WHEN count(*)=0 THEN NULL ELSE json_build_object(
            'sessions',count(*),
            'inputTokens',sum((usage->>'inputTokens')::bigint),
            'outputTokens',sum((usage->>'outputTokens')::bigint),
            'cacheReadTokens',sum((usage->>'cacheReadTokens')::bigint),
            'cacheWriteTokens',sum((usage->>'cacheWriteTokens')::bigint),
            'costUsd',round(sum((usage->>'costUsd')::numeric),6)::float8) END
          FROM nexo_sessions WHERE "taskId"=$1 AND usage IS NOT NULL)) AS totals
    FROM nexo_tasks t WHERE t.id=$1 AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM nexo_projects p WHERE p.id=t."projectId" AND p."deletedAt" IS NULL)`,
    [taskId],
  )
  return rows[0] ?? fail(404, 'Tarefa não encontrada.')
}

export async function listTrash(pool: Pool, input: { projectId?: string } = {}): Promise<Trash> {
  const { projectId } = parse(z.object({ projectId: uuid.optional() }), input)
  const { rows } = await pool.query<Trash>(
    `
    SELECT COALESCE((SELECT json_agg(p ORDER BY p."deletedAt" DESC) FROM nexo_projects p
      WHERE p."deletedAt" IS NOT NULL AND ($1::uuid IS NULL OR p.id=$1)),'[]') AS projects,
      COALESCE((SELECT json_agg(${taskJson} ORDER BY t."deletedAt" DESC) FROM nexo_tasks t
        JOIN nexo_projects p ON t."projectId"=p.id WHERE p."deletedAt" IS NULL AND t."deletedAt" IS NOT NULL
        AND ($1::uuid IS NULL OR p.id=$1)),'[]') AS tasks`,
    [projectId],
  )
  return rows[0]
}
