import type { Pool } from 'pg'
import { z } from 'zod'
import { githubApi, repoName } from './github.js'
import type { Store } from './store.js'

export type GitMetadata = {
  labels: string[]
  milestone: string | null
  branch: string | null
  sha: string | null
  draft: boolean
  requested: string[]
  updatedAt: string
  stateAt: string
}
export type GitEvent = {
  id: string
  taskId: string
  kind: 'commit' | 'pr' | 'issue' | 'comment'
  title: string
  url: string
  ref: string
  author: string
  state: string | null
  createdAt: string
  metadata?: GitMetadata | null
  history?: { state: string; at: string }[]
}
type Details = Omit<GitEvent, 'id' | 'taskId'>
type Linked = Omit<GitEvent, 'id'>
type Source = { details: Details; text: string; number?: number }
type Task = { id: string; number: number; githubIssue: number | null }
type Project = { id: string; key: string; repo: string }
type Api = Awaited<ReturnType<typeof githubApi>>

const schema = `
SELECT pg_advisory_xact_lock(hashtextextended('nexo:migrate',0));
CREATE TABLE IF NOT EXISTS nexo_github_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid NOT NULL REFERENCES nexo_tasks(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('commit','pr','issue','comment')),
  title text NOT NULL,
  url text NOT NULL,
  ref text NOT NULL,
  author text NOT NULL,
  state text,
  "createdAt" timestamptz NOT NULL,
  UNIQUE ("taskId",url)
);
ALTER TABLE nexo_github_events ADD COLUMN IF NOT EXISTS metadata jsonb;
ALTER TABLE nexo_github_events ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS nexo_github_task_time ON nexo_github_events("taskId","createdAt" DESC);
CREATE TABLE IF NOT EXISTS nexo_github_sync (
  "projectId" uuid PRIMARY KEY REFERENCES nexo_projects(id) ON DELETE CASCADE,
  repo text NOT NULL,
  checkpoint timestamptz NOT NULL
);
`

const id = z.number().int().positive().safe()
const time = z.iso.datetime({ offset: true })
const user = z.object({ login: z.string() }).nullish()
const issueSpec = z.object({
  number: id,
  title: z.string(),
  body: z.string().nullish(),
  user,
  state: z.enum(['open', 'closed']),
  created_at: time,
  updated_at: time,
  pull_request: z.unknown().optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
  milestone: z.object({ title: z.string() }).nullish(),
  closed_at: time.nullish(),
})
const prSpec = issueSpec.extend({
  merged_at: time.nullish(),
  head: z.object({
    ref: z.string(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{40}$/i)
      .optional(),
  }),
  draft: z.boolean().optional(),
  requested_reviewers: z.array(z.object({ login: z.string() })).nullish(),
})
const commentSpec = z.object({
  id,
  user,
  body: z.string().nullish(),
  created_at: time,
  updated_at: time,
  html_url: z.string(),
  issue_url: z.string().optional(),
  pull_request_url: z.string().optional(),
})
const signature = z.object({ name: z.string(), date: time })
const commitSpec = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/i),
  author: user,
  commit: z.object({ message: z.string(), author: signature.nullish(), committer: signature }),
})

function invalid(): never {
  throw Object.assign(
    new Error('Use um link de commit, PR, issue ou comentário do repositório deste projeto.'),
    { status: 400 },
  )
}
function summary(body: string) {
  // Remove caracteres nulos antes de persistir dados externos em PostgreSQL.
  return (
    Array.from(body.replace(/\0/g, '').replace(/\s+/g, ' ').trim()).slice(0, 320).join('') || 'Sem descrição'
  )
}
function issue(repo: string, item: z.infer<typeof issueSpec> | z.infer<typeof prSpec>): Source {
  const pr = 'head' in item
  return {
    details: {
      kind: pr ? 'pr' : 'issue',
      title: summary(item.title),
      url: `https://github.com/${repo}/${pr ? 'pull' : 'issues'}/${item.number}`,
      ref: '#' + item.number,
      author: item.user?.login || 'ghost',
      state: pr && item.merged_at ? 'merged' : item.state,
      createdAt: item.created_at,
      metadata: {
        labels: (item.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)).sort(),
        milestone: item.milestone?.title ?? null,
        branch: pr ? item.head.ref : null,
        sha: pr ? (item.head.sha ?? null) : null,
        draft: pr && !!item.draft,
        requested: pr ? (item.requested_reviewers?.map((r) => r.login).sort() ?? []) : [],
        updatedAt: item.updated_at,
        stateAt: (pr && item.merged_at) || item.closed_at || item.updated_at,
      },
    },
    text: [item.title, item.body, pr ? item.head.ref : ''].join('\n'),
    number: item.number,
  }
}
function commit(repo: string, item: z.infer<typeof commitSpec>): Source {
  return {
    details: {
      kind: 'commit',
      title: summary(item.commit.message.split('\n')[0]),
      url: `https://github.com/${repo}/commit/${item.sha}`,
      ref: item.sha.slice(0, 7),
      author: summary(item.author?.login || item.commit.author?.name || item.commit.committer.name),
      state: null,
      createdAt: item.commit.committer.date,
    },
    text: item.commit.message,
  }
}
function comment(repo: string, item: z.infer<typeof commentSpec>): Source {
  const match =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d*)#(issuecomment-|discussion_r)([1-9]\d*)$/i.exec(
      item.html_url,
    )
  if (!match || match[1].toLowerCase() !== repo.toLowerCase() || Number(match[5]) !== item.id) invalid()
  const number = Number(match[3])
  return {
    details: {
      kind: 'comment',
      title: summary(item.body || ''),
      url: `https://github.com/${repo}/${match[2]}/${number}#${match[4]}${item.id}`,
      ref: '#' + number,
      author: item.user?.login || 'ghost',
      state: null,
      createdAt: item.created_at,
    },
    text: item.body || '',
    number,
  }
}

// Caminhos externos são dados. Construa cada endpoint aqui, sempre em api.github.com.
async function resolveLink(api: Api, repo: string, url: string): Promise<Details> {
  const match =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:(commit)\/([a-f0-9]{7,40})|(pull|issues)\/([1-9]\d*)(?:#(issuecomment-|discussion_r)([1-9]\d*))?)$/i.exec(
      url.trim(),
    )
  if (!match || match[1].toLowerCase() !== repo.toLowerCase()) invalid()
  const path = `repos/${repo}/`
  if (match[2]) {
    const sha = match[3].toLowerCase()
    const { data } = await api.request(path + 'commits/' + sha, commitSpec)
    if (!data.sha.toLowerCase().startsWith(sha)) invalid()
    return commit(repo, data).details
  }
  const kind = match[4].toLowerCase()
  const number = Number(match[5])
  if (!Number.isSafeInteger(number)) invalid()
  if (match[6]) {
    const review = match[6].toLowerCase() === 'discussion_r'
    if ((review && kind !== 'pull') || !Number.isSafeInteger(Number(match[7]))) invalid()
    const { data } = await api.request(
      path + (review ? 'pulls' : 'issues') + '/comments/' + match[7],
      commentSpec,
    )
    const row = comment(repo, data)
    if (row.details.url.toLowerCase() !== url.trim().toLowerCase()) invalid()
    return row.details
  }
  const { data } =
    kind === 'pull'
      ? await api.request(path + 'pulls/' + number, prSpec)
      : await api.request(path + 'issues/' + number, issueSpec)
  if (data.number !== number || data.pull_request) invalid()
  return issue(repo, data).details
}

// A primeira leitura cobre 30 dias. Depois, sobrepomos 5 min ao último início
// bem-sucedido. Cada consulta lê no máximo 3 páginas de 100. A listagem de PRs
// não aceita since, então interrompemos ao alcançar o primeiro PR mais antigo.
const day = 86400000
async function recent(api: Api, repo: string, since: number) {
  const path = `repos/${repo}/`
  const result: Source[] = []
  const after = '&since=' + encodeURIComponent(new Date(since).toISOString())
  const sort = 'sort=updated&direction=desc'
  for await (const item of api.pages(path + 'issues?state=all&' + sort + after, issueSpec, 3)) {
    if (!item.pull_request) result.push(issue(repo, item))
  }
  for await (const item of api.pages(path + 'pulls?state=all&' + sort, prSpec, 3)) {
    if (Date.parse(item.updated_at) < since) break
    result.push(issue(repo, item))
  }
  try {
    for await (const item of api.pages(path + 'commits?' + after.slice(1), commitSpec, 3))
      result.push(commit(repo, item))
  } catch (error) {
    // O GitHub responde 409 ao listar commits de um repositório vazio.
    if (!(error instanceof Error && 'githubStatus' in error && error.githubStatus === 409)) throw error
  }
  for (const type of ['issues', 'pulls']) {
    for await (const item of api.pages(path + type + '/comments?' + sort + after, commentSpec, 3)) {
      result.push(comment(repo, item))
    }
  }
  return result
}

// #42 é uma issue/PR já vinculada ao projeto. Não é o número local da tarefa.
// Reconhecemos também a chave em branches como feature/orb-08-ajuste.
function associate(
  key: string,
  tasks: Task[],
  known: Pick<Linked, 'taskId' | 'kind' | 'url' | 'ref'>[],
  incoming: Source[],
) {
  const local = new Map(tasks.map((t) => [t.number, t.id]))
  const refs = new Map<number, Set<string>>()
  const urls = new Map<string, Set<string>>()
  function bind(number: number, taskId: string) {
    if (!refs.has(number)) refs.set(number, new Set())
    refs.get(number)!.add(taskId)
  }
  for (const task of tasks) if (task.githubIssue) bind(task.githubIssue, task.id)
  for (const row of known) {
    if (row.kind === 'pr' || row.kind === 'issue') bind(Number(row.ref.slice(1)), row.taskId)
    if (!urls.has(row.url)) urls.set(row.url, new Set())
    urls.get(row.url)!.add(row.taskId)
  }
  const taskKey = new RegExp(`(?<![\\p{L}\\p{N}])${key}-0*([1-9]\\d*)(?![\\p{L}\\p{N}])`, 'giu')
  const linked = new Map<string, Linked>()
  for (const { text, number, details } of incoming) {
    const ids = new Set(urls.get(details.url))
    if (number) for (const id of refs.get(number) ?? []) ids.add(id)
    for (const match of text.matchAll(taskKey)) {
      const taskId = local.get(Number(match[1]))
      if (taskId) ids.add(taskId)
    }
    for (const match of text.matchAll(/(?<![\p{L}\p{N}_/])#([1-9]\d*)(?![\p{L}\p{N}_])/gu)) {
      for (const id of refs.get(Number(match[1])) ?? []) ids.add(id)
    }
    for (const taskId of ids) {
      if (number && (details.kind === 'issue' || details.kind === 'pr')) bind(number, taskId)
      linked.set(taskId + details.url, { ...details, taskId })
    }
  }
  return [...linked.values()]
}

// Um único comando grava alterações, atividade, checkpoint e notificação
// na mesma transação. Releituras sem alterações não alimentam o histórico.
const persist = `
WITH incoming AS (
  SELECT e.*, t."projectId", t.number, p.key
  FROM jsonb_to_recordset($1::jsonb)
    AS e("taskId" uuid,kind text,title text,url text,ref text,author text,state text,"createdAt" timestamptz,metadata jsonb)
  JOIN nexo_tasks t ON t.id=e."taskId"
  JOIN nexo_projects p ON p.id=t."projectId"
  WHERE p.id=$2 AND p.repo=$3 AND NOT p.locked AND NOT t.locked AND p."deletedAt" IS NULL AND t."deletedAt" IS NULL
), changed AS (
  INSERT INTO nexo_github_events AS g ("taskId",kind,title,url,ref,author,state,"createdAt",metadata,history)
  SELECT "taskId",kind,title,url,ref,author,state,"createdAt",metadata,
    CASE WHEN state IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('state',state,
      'at',CASE WHEN state='open' THEN "createdAt" ELSE (metadata->>'stateAt')::timestamptz END)) END
  FROM incoming
  ON CONFLICT ("taskId",url) DO UPDATE
    SET title=EXCLUDED.title,state=EXCLUDED.state,author=EXCLUDED.author,metadata=EXCLUDED.metadata,
        history=CASE WHEN g.state IS DISTINCT FROM EXCLUDED.state THEN
          g.history || jsonb_build_array(jsonb_build_object('state',EXCLUDED.state,'at',EXCLUDED.metadata->>'stateAt'))
          WHEN g.history='[]'::jsonb THEN EXCLUDED.history ELSE g.history END
    WHERE (g.title,g.state,g.author,g.metadata-'updatedAt'-'stateAt') IS DISTINCT FROM
          (EXCLUDED.title,EXCLUDED.state,EXCLUDED.author,EXCLUDED.metadata-'updatedAt'-'stateAt')
  RETURNING *
), delta AS (
  SELECT g.*,i."projectId",i.key,i.number,old.id IS NULL AS added,old.state AS previous
  FROM changed g JOIN incoming i USING ("taskId",url)
  LEFT JOIN nexo_github_events old ON old.id=g.id
), feed AS (
  INSERT INTO nexo_activity ("projectId","taskId",actor,action)
  SELECT "projectId","taskId",CASE WHEN $4::timestamptz IS NULL THEN $5::text ELSE 'GitHub' END,
    (CASE WHEN added THEN 'vinculou ' ELSE 'atualizou ' END) ||
    (CASE kind WHEN 'pr' THEN 'PR' WHEN 'comment' THEN 'comentário em' ELSE kind END)
    || ' ' || ref || ' em ' || key || '-' || number ||
    CASE WHEN NOT added AND state IS DISTINCT FROM previous THEN
      CASE state WHEN 'closed' THEN ' (fechado)' WHEN 'merged' THEN ' (integrado)' WHEN 'open' THEN ' (reaberto)' ELSE '' END
    ELSE '' END
  FROM delta ORDER BY "createdAt"
), checkpoint AS (
  INSERT INTO nexo_github_sync ("projectId",repo,checkpoint)
  SELECT $2::uuid,$3,$4::timestamptz WHERE $4::timestamptz IS NOT NULL
  ON CONFLICT ("projectId") DO UPDATE SET repo=EXCLUDED.repo,checkpoint=EXCLUDED.checkpoint
)
SELECT count(*) FILTER (WHERE added)::int AS added,count(*) FILTER (WHERE NOT added)::int AS updated,
       CASE WHEN count(*)>0 THEN pg_notify('nexo_change',$2::uuid::text) END
FROM delta
`

export class GithubEvents {
  constructor(
    private pool: Pool,
    private store: Store,
  ) {}
  async migrate() {
    await this.pool.query(schema)
  }

  async list({ projectId }: { projectId: string }): Promise<GitEvent[]> {
    const { rows } = await this.pool.query<{ event: GitEvent }>(
      `
      SELECT to_jsonb(e) AS event FROM nexo_github_events e
      JOIN nexo_tasks t ON t.id=e."taskId"
      JOIN nexo_projects p ON p.id=t."projectId"
      WHERE t."projectId"=$1 AND p."deletedAt" IS NULL AND t."deletedAt" IS NULL
        AND lower(split_part(e.url,'/',4)||'/'||split_part(e.url,'/',5))=lower(p.repo)
      ORDER BY e."createdAt" DESC,e.id`,
      [projectId],
    )
    return rows.map((r) => r.event)
  }

  private async project(projectId: string) {
    const {
      rows: [project],
    } = await this.pool.query<Project>(
      'SELECT id,key,repo FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL AND NOT locked',
      [projectId],
    )
    if (!project?.repo || !repoName.test(project.repo))
      throw Object.assign(new Error('Conecte um repositório do GitHub ao projeto.'), { status: 400 })
    return project
  }

  private async save(project: Project, rows: Linked[], checkpoint: Date | null) {
    const {
      rows: [{ added, updated }],
    } = await this.pool.query<{ added: number; updated: number }>(persist, [
      JSON.stringify(rows),
      project.id,
      project.repo,
      checkpoint,
      this.store.currentActor(),
    ])
    return { added, updated }
  }

  async sync({ projectId }: { projectId: string }): Promise<{ added: number; updated: number }> {
    return this.store.withGithubLock(projectId, async () => {
      const project = await this.project(projectId)
      const { rows: tasks } = await this.pool.query<Task>(
        'SELECT id,number,"githubIssue" FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL AND NOT locked',
        [projectId],
      )
      if (!tasks.length) return { added: 0, updated: 0 }
      const {
        rows: [cursor],
      } = await this.pool.query<{ checkpoint: Date }>(
        'SELECT checkpoint FROM nexo_github_sync WHERE "projectId"=$1 AND repo=$2',
        [projectId, project.repo],
      )
      const start = new Date()
      const since = Math.max(start.getTime() - 30 * day, (cursor?.checkpoint.getTime() ?? 0) - 5 * 60000)
      const incoming = await recent(await githubApi(), project.repo, since)
      if (!incoming.length) return this.save(project, [], start)
      const { rows: known } = await this.pool.query<Pick<Linked, 'taskId' | 'kind' | 'url' | 'ref'>>(
        `
        SELECT e."taskId",e.kind,e.url,e.ref FROM nexo_github_events e JOIN nexo_tasks t ON t.id=e."taskId"
        WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND NOT t.locked AND lower(split_part(e.url,'/',4)||'/'||split_part(e.url,'/',5))=lower($2)
        AND (e.kind IN ('pr','issue') OR e.url=ANY($3::text[]))`,
        [projectId, project.repo, incoming.map((row) => row.details.url)],
      )
      return this.save(project, associate(project.key, tasks, known, incoming), start)
    })
  }

  async link({ taskId, url }: { taskId: string; url: string }): Promise<GitEvent> {
    const {
      rows: [task],
    } = await this.pool.query<{ projectId: string }>(
      'SELECT "projectId" FROM nexo_tasks WHERE id=$1 AND "deletedAt" IS NULL AND NOT locked',
      [taskId],
    )
    if (!task) throw Object.assign(new Error('Tarefa não encontrada.'), { status: 404 })
    return this.store.withGithubLock(task.projectId, async () => {
      const project = await this.project(task.projectId)
      const details = await resolveLink(await githubApi(), project.repo, url)
      await this.save(project, [{ taskId, ...details }], null)
      const {
        rows: [row],
      } = await this.pool.query<{ event: GitEvent }>(
        'SELECT to_jsonb(e) AS event FROM nexo_github_events e WHERE "taskId"=$1 AND url=$2',
        [taskId, details.url],
      )
      if (!row) throw Object.assign(new Error('A tarefa mudou. Confira o vínculo.'), { status: 409 })
      return row.event
    })
  }
}
