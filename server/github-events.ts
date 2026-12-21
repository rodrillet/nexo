import type { Pool, PoolClient } from 'pg'
import { applyMigration } from './migrations.js'
import { z } from 'zod'
import { githubApi, repoName } from './github.js'
import type { Store } from './store.js'
import { mcp } from './store-support.js'

export type GitMetadata = {
  labels: string[]
  milestone: string | null
  branch: string | null
  sha: string | null
  draft: boolean
  requested: string[]
  updatedAt: string
  stateAt: string
  /** O corpo do PR registra os testes feitos. Vale quando o repositório não tem verificações. */
  tests?: boolean
}
/** Resultado agregado das verificações do commit mais recente do PR. */
export type Checks = 'pass' | 'fail' | 'pending'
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
  checks?: Checks | null
  history?: { state: string; at: string }[]
}
type Details = Omit<GitEvent, 'id' | 'taskId'> & { remoteUpdatedAt?: string }
type Linked = Details & { taskId: string }
type Source = { details: Details; text: string; number?: number; review?: string }
type Task = { id: string; number: number; githubIssue: number | null }
// Linha alterada de fato pelo persist. Só ela pode mover a tarefa, então reler não move de novo.
type Delta = {
  taskId: string
  url: string
  state: string | null
  previous: string | null
  added: boolean
  draft: boolean
  wasDraft: boolean
}
type Move = { taskId: string; to: 'review' | 'doing' | 'done'; ref: string }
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
ALTER TABLE nexo_github_events ADD COLUMN IF NOT EXISTS "remoteUpdatedAt" timestamptz;
ALTER TABLE nexo_github_events ADD COLUMN IF NOT EXISTS checks text;
CREATE TABLE IF NOT EXISTS nexo_github_deliveries (
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  delivery uuid NOT NULL,
  digest text NOT NULL,
  received timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("projectId",delivery)
);
CREATE INDEX IF NOT EXISTS nexo_github_delivery_received ON nexo_github_deliveries(received);
CREATE TABLE IF NOT EXISTS nexo_github_pending (
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  repo text NOT NULL,
  url text NOT NULL,
  refs bigint[] NOT NULL,
  details jsonb NOT NULL,
  received timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("projectId",url)
);
CREATE INDEX IF NOT EXISTS nexo_github_pending_received ON nexo_github_pending(received);
CREATE INDEX IF NOT EXISTS nexo_github_pending_refs ON nexo_github_pending USING gin(refs);
ALTER TABLE nexo_github_events ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS nexo_github_repo ON nexo_github_events ((lower(split_part(url,'/',4)||'/'||split_part(url,'/',5))));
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
const reviewSpec = z.object({
  id,
  user,
  body: z.string().nullish(),
  state: z.string(),
  submitted_at: time.nullish(),
  html_url: z.string(),
})
const checkRuns = z.object({
  check_runs: z.array(z.object({ status: z.string(), conclusion: z.string().nullish() })),
})
const statuses = z.object({ statuses: z.array(z.object({ state: z.string() })) })
const failures = new Set(['failure', 'error', 'timed_out', 'action_required', 'startup_failure', 'cancelled'])
const waiting = new Set(['queued', 'in_progress', 'pending', 'waiting', 'requested'])
/** Resume os estados de check runs e status de um commit. Sem nenhum, não há sinal. */
export function rollup(states: string[]): Checks | null {
  if (!states.length) return null
  if (states.some((s) => failures.has(s))) return 'fail'
  return states.some((s) => waiting.has(s)) ? 'pending' : 'pass'
}
// Seção de testes com conteúdo no corpo do PR, como "## Como testar".
const tested = /^#{1,6}[ \t]*(como testar|testes|test plan|testing)\b[^\n]*\n+[ \t]*\S/imu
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
      remoteUpdatedAt: item.updated_at,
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
        ...(pr && tested.test(item.body ?? '') ? { tests: true } : {}),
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
      remoteUpdatedAt: item.updated_at,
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

const pushSpec = z.object({
  ref: z.string(),
  commits: z
    .array(
      z.object({
        id: commitSpec.shape.sha,
        message: z.string(),
        timestamp: time,
        author: z.object({ name: z.string(), username: z.string().nullish() }),
      }),
    )
    .max(2048),
})

function webhookSources(repo: string, kind: string, raw: unknown): Source[] {
  if (kind === 'push') {
    const push = pushSpec.parse(raw)
    return push.commits.map((item) => {
      const row = commit(repo, {
        sha: item.id,
        author: item.author.username ? { login: item.author.username } : null,
        commit: { message: item.message, committer: { name: item.author.name, date: item.timestamp } },
      })
      if (push.ref.startsWith('refs/heads/')) row.text += '\n' + push.ref.slice(11)
      return row
    })
  }
  const { action } = z.object({ action: z.string() }).parse(raw)
  if (action === 'deleted') return []
  if (kind === 'issues') {
    const item = z.object({ issue: issueSpec }).parse(raw).issue
    if (item.pull_request) invalid()
    return [issue(repo, item)]
  }
  if (kind === 'pull_request') {
    return [issue(repo, z.object({ pull_request: prSpec }).parse(raw).pull_request)]
  }
  if (kind === 'pull_request_review') {
    // Só a revisão enviada conta. Edição ou descarte não mudam a etapa.
    if (action !== 'submitted') return []
    const data = z.object({ review: reviewSpec, pull_request: prSpec }).parse(raw)
    const { review, pull_request: pr } = data
    const url = `https://github.com/${repo}/pull/${pr.number}#pullrequestreview-${review.id}`
    if (review.html_url.toLowerCase() !== url.toLowerCase()) invalid()
    const state = review.state.toLowerCase()
    const at = review.submitted_at ?? pr.updated_at
    return [
      {
        details: {
          kind: 'comment',
          remoteUpdatedAt: at,
          title: summary(
            review.body || (state === 'changes_requested' ? 'Alterações solicitadas' : 'Revisão'),
          ),
          url,
          ref: '#' + pr.number,
          author: review.user?.login || 'ghost',
          state: null,
          createdAt: at,
        },
        text: [pr.title, pr.body, pr.head.ref].join('\n'),
        number: pr.number,
        review: state,
      },
    ]
  }
  const review = kind === 'pull_request_review_comment'
  const parent = z.object({ number: id })
  const source = comment(repo, z.object({ comment: commentSpec }).parse(raw).comment)
  const number = review
    ? z.object({ pull_request: parent }).parse(raw).pull_request.number
    : z.object({ issue: parent }).parse(raw).issue.number
  if (
    source.number !== number ||
    (review
      ? !source.details.url.includes('/pull/' + number + '#discussion_r')
      : !source.details.url.includes('#issuecomment-'))
  )
    invalid()
  return [source]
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

// A primeira leitura cobre 30 dias. Depois, sobrepomos 5 min ao último ponto
// lido. Issues e comentários vêm em ordem crescente de atualização: se a janela
// passar de 3 páginas, o checkpoint para no último item lido e a próxima sync
// continua dali. A listagem de PRs não aceita since nem retomada, então lê até
// 10 páginas em ordem decrescente e para no primeiro PR mais antigo.
const day = 86400000
type Window = { items: Source[]; horizon: number | null; partial: boolean }
async function recent(api: Api, repo: string, since: number): Promise<Window> {
  const path = `repos/${repo}/`
  const items: Source[] = []
  let horizon: number | null = null
  let partial = false
  const stop = (at: string) => {
    const t = Date.parse(at)
    horizon = horizon === null ? t : Math.min(horizon, t)
  }
  const after = '&since=' + encodeURIComponent(new Date(since).toISOString())
  const ascending = 'sort=updated&direction=asc'
  const issues = { truncated: false }
  let last = ''
  for await (const item of api.pages(path + 'issues?state=all&' + ascending + after, issueSpec, 3, issues)) {
    last = item.updated_at
    if (!item.pull_request) items.push(issue(repo, item))
  }
  if (issues.truncated) stop(last)
  const pulls = { truncated: false }
  let reached = false
  for await (const item of api.pages(
    path + 'pulls?state=all&sort=updated&direction=desc',
    prSpec,
    10,
    pulls,
  )) {
    if (Date.parse(item.updated_at) < since) {
      reached = true
      break
    }
    items.push(issue(repo, item))
  }
  if (pulls.truncated && !reached) partial = true
  const commits = { truncated: false }
  try {
    for await (const item of api.pages(path + 'commits?' + after.slice(1), commitSpec, 10, commits))
      items.push(commit(repo, item))
  } catch (error) {
    // O GitHub responde 409 ao listar commits de um repositório vazio.
    if (!(error instanceof Error && 'githubStatus' in error && error.githubStatus === 409)) throw error
  }
  if (commits.truncated) partial = true
  for (const type of ['issues', 'pulls']) {
    const comments = { truncated: false }
    let at = ''
    for await (const item of api.pages(
      path + type + '/comments?' + ascending + after,
      commentSpec,
      3,
      comments,
    )) {
      at = item.updated_at
      items.push(comment(repo, item))
    }
    if (comments.truncated) stop(at)
  }
  if (partial) console.warn('[nexo] sync do GitHub em %s passou de 1.000 PRs ou commits na janela.', repo)
  return { items, horizon, partial }
}

function references(text: string) {
  return [...text.matchAll(/(?<![\p{L}\p{N}_/])#([1-9]\d*)(?![\p{L}\p{N}_])/gu)]
    .map((m) => Number(m[1]))
    .filter(Number.isSafeInteger)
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
    for (const n of references(text)) for (const id of refs.get(n) ?? []) ids.add(id)
    for (const taskId of ids) {
      if (number && (details.kind === 'issue' || details.kind === 'pr')) bind(number, taskId)
      linked.set(taskId + details.url, { ...details, taskId })
    }
  }
  return [...linked.values()]
}

// "Closes ORB-12" ou "Fecha ORB-12" no título ou corpo do PR conclui a tarefa ao integrar.
function closes(key: string, text: string) {
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|fecha|corrige|resolve)\\s*:?\\s+${key}-0*([1-9]\\d*)(?![\\p{L}\\p{N}])`,
    'giu',
  )
  return new Set([...text.matchAll(pattern)].map((m) => Number(m[1])))
}

// Traduz as mudanças gravadas em movimentos. PR pronto leva doing a review,
// alterações solicitadas devolvem review a doing e o merge que fecha a chave conclui.
function plan(key: string, tasks: Task[], incoming: Source[], deltas: Delta[]): Move[] {
  const number = new Map(tasks.map((t) => [t.id, t.number]))
  const source = new Map(incoming.map((x) => [x.details.url, x]))
  const moves: Move[] = []
  for (const d of deltas) {
    const from = source.get(d.url)
    if (!from) continue
    const ref = from.details.ref
    if (from.details.kind === 'pr') {
      if (d.state === 'open' && !d.draft && (d.added || d.previous !== 'open' || d.wasDraft))
        moves.push({ taskId: d.taskId, to: 'review', ref })
      if (
        d.state === 'merged' &&
        d.previous !== 'merged' &&
        closes(key, from.text).has(number.get(d.taskId)!)
      )
        moves.push({ taskId: d.taskId, to: 'done', ref })
    } else if (d.added && from.review === 'changes_requested')
      moves.push({ taskId: d.taskId, to: 'doing', ref })
  }
  return moves
}

// Um único comando grava alterações, atividade, checkpoint e notificação
// na mesma transação. Releituras sem alterações não alimentam o histórico.
const persist = `
WITH incoming AS (
  SELECT e.*, t."projectId", t.number, p.key
  FROM jsonb_to_recordset($1::jsonb)
    AS e("taskId" uuid,kind text,title text,url text,ref text,author text,state text,"createdAt" timestamptz,metadata jsonb,"remoteUpdatedAt" timestamptz)
  JOIN nexo_tasks t ON t.id=e."taskId"
  JOIN nexo_projects p ON p.id=t."projectId"
  WHERE p.id=$2 AND p.repo=$3 AND NOT p.locked AND NOT t.locked AND p."deletedAt" IS NULL AND t."deletedAt" IS NULL
), changed AS (
  INSERT INTO nexo_github_events AS g ("taskId",kind,title,url,ref,author,state,"createdAt",metadata,"remoteUpdatedAt",history)
  SELECT "taskId",kind,title,url,ref,author,state,"createdAt",metadata,"remoteUpdatedAt",
    CASE WHEN state IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('state',state,
      'at',CASE WHEN state='open' THEN "createdAt" ELSE (metadata->>'stateAt')::timestamptz END)) END
  FROM incoming
  ON CONFLICT ("taskId",url) DO UPDATE
    SET title=EXCLUDED.title,state=EXCLUDED.state,author=EXCLUDED.author,metadata=EXCLUDED.metadata,
        "remoteUpdatedAt"=EXCLUDED."remoteUpdatedAt",
        history=CASE WHEN g.state IS DISTINCT FROM EXCLUDED.state THEN
          g.history || jsonb_build_array(jsonb_build_object('state',EXCLUDED.state,'at',EXCLUDED.metadata->>'stateAt'))
          WHEN g.history='[]'::jsonb THEN EXCLUDED.history ELSE g.history END
    WHERE (EXCLUDED."remoteUpdatedAt" IS NULL OR EXCLUDED."remoteUpdatedAt" >=
             COALESCE(g."remoteUpdatedAt",(g.metadata->>'updatedAt')::timestamptz,g."createdAt"))
      AND (g.title,g.state,g.author,g.metadata-'updatedAt'-'stateAt',g."remoteUpdatedAt") IS DISTINCT FROM
          (EXCLUDED.title,EXCLUDED.state,EXCLUDED.author,EXCLUDED.metadata-'updatedAt'-'stateAt',EXCLUDED."remoteUpdatedAt")
  RETURNING *
), delta AS (
  SELECT g.*,i."projectId",i.key,i.number,old.id IS NULL AS added,old.state AS previous,
    coalesce((old.metadata->>'draft')::boolean,false) AS "wasDraft"
  FROM changed g JOIN incoming i USING ("taskId",url)
  LEFT JOIN nexo_github_events old ON old.id=g.id
  WHERE old.id IS NULL OR (old.title,old.state,old.author,old.metadata-'updatedAt'-'stateAt') IS DISTINCT FROM
    (g.title,g.state,g.author,g.metadata-'updatedAt'-'stateAt')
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
       CASE WHEN count(*)>0 THEN pg_notify('nexo_change',$2::uuid::text) END,
       coalesce(jsonb_agg(jsonb_build_object('taskId',"taskId",'url',url,'state',state,'previous',previous,
         'added',added,'draft',coalesce((metadata->>'draft')::boolean,false),'wasDraft',"wasDraft"))
         FILTER (WHERE kind IN ('pr','comment')),'[]'::jsonb) AS deltas
FROM delta
`

export class GithubEvents {
  constructor(
    private pool: Pool,
    private store: Store,
  ) {}
  async migrate() {
    await applyMigration(this.pool, '003-github', schema)
  }

  async list({
    projectId,
    taskId,
    limit = 50,
  }: {
    projectId: string
    taskId?: string
    limit?: number
  }): Promise<GitEvent[]> {
    const { rows } = await this.pool.query<{ event: GitEvent }>(
      `
      SELECT to_jsonb(e)-'remoteUpdatedAt' AS event FROM nexo_github_events e
      JOIN nexo_tasks t ON t.id=e."taskId"
      JOIN nexo_projects p ON p.id=t."projectId"
      WHERE t."projectId"=$1 AND p."deletedAt" IS NULL AND t."deletedAt" IS NULL
        AND lower(split_part(e.url,'/',4)||'/'||split_part(e.url,'/',5))=lower(p.repo)
        AND ($2::uuid IS NULL OR t.id=$2)
      ORDER BY e."createdAt" DESC,e.id LIMIT $3`,
      [projectId, taskId ?? null, Math.min(Math.max(limit, 1), 1000)],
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

  /** Grava tudo numa transação curta. Chame dentro de withGithubLock, que já serializa com o webhook. */
  private async atomic<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN; SET LOCAL lock_timeout='3s'")
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  private async save(
    project: Project,
    rows: Linked[],
    checkpoint: Date | null,
    client?: PoolClient,
    actor?: string,
  ) {
    const {
      rows: [{ added, updated, deltas }],
    } = await (client ?? this.pool).query<{ added: number; updated: number; deltas: Delta[] }>(persist, [
      JSON.stringify(rows),
      project.id,
      project.repo,
      checkpoint,
      actor ?? (client ? 'GitHub' : this.store.currentActor()),
    ])
    return { added, updated, deltas }
  }

  // Roda depois do COMMIT, fora do contexto MCP: o GitHub age como sistema, sem
  // herdar o convite de quem pediu a sync. Cada tarefa é relida e conflitos só pulam.
  private async advance(project: Project, moves: Move[]) {
    if (!moves.length) return
    await mcp.exit(async () => {
      for (const move of moves) {
        try {
          await this.move(project, move)
        } catch (error) {
          const status = error instanceof Error && 'status' in error ? error.status : null
          if (status !== 409 && status !== 404)
            console.warn('[nexo] GitHub não moveu a tarefa %s: %s', move.taskId, String(error))
        }
      }
    })
  }

  private async move(project: Project, { taskId, to, ref }: Move) {
    const {
      rows: [task],
    } = await this.pool.query<{
      version: number
      status: string
      number: number
      open: number
      waiting: number
      columns: { id: string; status: string }[]
    }>(
      `SELECT t.version,t.status,t.number,p.columns,
        (SELECT count(*)::int FROM jsonb_array_elements(to_jsonb(t.steps)) s WHERE NOT coalesce((s->>'done')::boolean,false)) AS open,
        (SELECT count(*)::int FROM nexo_tasks d WHERE d.id=ANY(t."dependsOn") AND (d.status<>'done' OR d."deletedAt" IS NOT NULL)) AS waiting
       FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
       WHERE t.id=$1 AND p.id=$2 AND NOT t.locked AND NOT p.locked AND t."deletedAt" IS NULL
         AND p."deletedAt" IS NULL AND t.intervention IS NULL AND t.status<>'done'`,
      [taskId, project.id],
    )
    if (!task || task.status === to) return
    if (to === 'review' && task.status !== 'doing') return
    if (to === 'doing' && task.status !== 'review') return
    if (to === 'done' && (task.open || task.waiting)) {
      const reasons = [
        task.open ? task.open + (task.open > 1 ? ' etapas abertas' : ' etapa aberta') : '',
        task.waiting
          ? task.waiting + (task.waiting > 1 ? ' dependências pendentes' : ' dependência pendente')
          : '',
      ].filter(Boolean)
      const body = `PR ${ref} integrado, mas ${project.key}-${task.number} não foi concluída: ${reasons.join(' e ')}.`
      const seen = await this.pool.query(
        `SELECT 1 FROM nexo_notes WHERE "taskId"=$1 AND author='GitHub' AND body=$2`,
        [taskId, body],
      )
      if (!seen.rowCount) await this.store.addNote({ taskId, author: 'GitHub', kind: 'analysis', body })
      return
    }
    const column = task.columns.find((c) => c.status === to)
    if (!column) return
    await this.store.updateTask({
      taskId,
      version: task.version,
      status: to,
      columnId: column.id,
      actor: 'GitHub',
    })
  }

  // O recibo e os eventos são confirmados juntos. Uma falha deixa a entrega
  // disponível para reenvio e não avança o cursor da consulta periódica.
  async deliver(input: {
    projectId: string
    repo: string
    delivery: string
    digest: string
    kind: string
    raw: unknown
  }) {
    const { projectId, repo, delivery, digest, kind, raw } = input
    const client = await this.pool.connect()
    let moved: { project: Project; moves: Move[] } | null = null
    try {
      await client.query("BEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='6s'")
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('nexo:github:' || $1::uuid::text, 0))",
        [projectId],
      )
      const {
        rows: [project],
      } = await client.query<Project>(
        'SELECT id,key,repo FROM nexo_projects WHERE id=$1 AND lower(repo)=$2 AND "deletedAt" IS NULL AND NOT locked FOR SHARE',
        [projectId, repo],
      )
      if (!project || kind === 'ping') {
        await client.query('COMMIT')
        return project ? 204 : 403
      }
      const result = await client.query(
        'INSERT INTO nexo_github_deliveries ("projectId",delivery,digest) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [projectId, delivery, digest],
      )
      if (!result.rowCount) {
        const {
          rows: [found],
        } = await client.query<{ digest: string }>(
          'SELECT digest FROM nexo_github_deliveries WHERE "projectId"=$1 AND delivery=$2',
          [projectId, delivery],
        )
        await client.query('COMMIT')
        return found?.digest === digest ? 204 : 409
      }
      await client.query(
        `DELETE FROM nexo_github_deliveries WHERE "projectId"=$1 AND received<now()-interval '30 days'`,
        [projectId],
      )
      await client.query(
        `DELETE FROM nexo_github_pending WHERE "projectId"=$1 AND received<now()-interval '30 days'`,
        [projectId],
      )
      const incoming = webhookSources(project.repo, kind, raw)
      if (incoming.length) {
        const tasks = await this.tasks(projectId, client)
        const { moves } = await this.ingest(project, tasks, incoming, null, client)
        moved = { project, moves }
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    // O recibo já foi confirmado: mover a tarefa não pode pedir reenvio.
    if (moved) await this.advance(moved.project, moved.moves)
    return 204
  }

  private async tasks(projectId: string, db: Pool | PoolClient) {
    const { rows } = await db.query<Task>(
      'SELECT id,number,"githubIssue" FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL AND NOT locked',
      [projectId],
    )
    return rows
  }

  private async ingest(
    project: Project,
    tasks: Task[],
    incoming: Source[],
    checkpoint: Date | null,
    client?: PoolClient,
    actor?: string,
  ) {
    const db = client ?? this.pool
    // Um push ou comentário pode chegar antes do PR que o liga à tarefa.
    // Guarde apenas os campos normalizados e os números necessários ao vínculo.
    const parents = incoming
      .filter((x) => x.details.kind === 'pr' || x.details.kind === 'issue')
      .map((x) => x.number)
    if (parents.length) {
      const { rows } = await db.query<{ details: Details; refs: string[] }>(
        `SELECT details,refs FROM nexo_github_pending
         WHERE "projectId"=$1 AND lower(repo)=lower($2) AND refs && $3::bigint[]
         AND received>=now()-interval '30 days'`,
        [project.id, project.repo, parents],
      )
      const current = new Map(incoming.map((x) => [x.details.url, x]))
      for (const { details, refs } of rows) {
        const newer = current.get(details.url)
        if (
          newer &&
          Date.parse(newer.details.remoteUpdatedAt ?? newer.details.createdAt) >=
            Date.parse(details.remoteUpdatedAt ?? details.createdAt)
        )
          continue
        incoming.push({ details, text: refs.map((n) => '#' + n).join(' ') })
      }
    }
    const { rows: known } = await db.query<Pick<Linked, 'taskId' | 'kind' | 'url' | 'ref'>>(
      `
        SELECT e."taskId",e.kind,e.url,e.ref FROM nexo_github_events e JOIN nexo_tasks t ON t.id=e."taskId"
        WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND NOT t.locked AND lower(split_part(e.url,'/',4)||'/'||split_part(e.url,'/',5))=lower($2)
        AND (e.kind IN ('pr','issue') OR e.url=ANY($3::text[]))`,
      [project.id, project.repo, incoming.map((row) => row.details.url)],
    )
    const linked = associate(project.key, tasks, known, incoming)
    const matched = new Set(linked.map((x) => x.url))
    if (client) {
      const pending = incoming
        .filter(
          (x) => !matched.has(x.details.url) && (x.details.kind === 'commit' || x.details.kind === 'comment'),
        )
        .map(({ number, details, text }) => ({
          details,
          refs: [...new Set([...(number ? [number] : []), ...references(text)])],
        }))
        .filter((x) => x.refs.length)
      if (pending.length)
        await client.query(
          `INSERT INTO nexo_github_pending AS p("projectId",repo,url,refs,details)
         SELECT $1,$2,details->>'url',refs,details FROM jsonb_to_recordset($3::jsonb) AS x(details jsonb,refs bigint[])
         ON CONFLICT ("projectId",url) DO UPDATE SET refs=EXCLUDED.refs,details=EXCLUDED.details,received=now()
         WHERE (EXCLUDED.details->>'remoteUpdatedAt')::timestamptz > (p.details->>'remoteUpdatedAt')::timestamptz`,
          [project.id, project.repo, JSON.stringify(pending)],
        )
    }
    const { added, updated, deltas } = await this.save(project, linked, checkpoint, client, actor)
    if (matched.size)
      await db.query('DELETE FROM nexo_github_pending WHERE "projectId"=$1 AND url=ANY($2::text[])', [
        project.id,
        [...matched],
      ])
    return { added, updated, moves: plan(project.key, tasks, incoming, deltas) }
  }

  async sync({ projectId }: { projectId: string }): Promise<{ added: number; updated: number }> {
    return this.store.withGithubLock(projectId, async () => {
      const project = await this.project(projectId)
      const tasks = await this.tasks(projectId, this.pool)
      if (!tasks.length) return { added: 0, updated: 0 }
      const {
        rows: [cursor],
      } = await this.pool.query<{ checkpoint: Date }>(
        'SELECT checkpoint FROM nexo_github_sync WHERE "projectId"=$1 AND repo=$2',
        [projectId, project.repo],
      )
      const start = new Date()
      const since = Math.max(start.getTime() - 30 * day, (cursor?.checkpoint.getTime() ?? 0) - 5 * 60000)
      const api = await githubApi()
      const found = await recent(api, project.repo, since)
      // Janela incompleta: avança só até o último item lido para retomar na próxima sync,
      // sempre um pouco além do checkpoint anterior para não repetir a mesma janela.
      const checkpoint =
        found.horizon === null
          ? start
          : new Date(Math.max(found.horizon, (cursor?.checkpoint.getTime() ?? 0) + 1000))
      const actor = this.store.currentActor()
      if (!found.items.length) {
        const { added, updated } = await this.save(project, [], checkpoint, undefined, actor)
        await this.verify(project, api)
        return { added, updated }
      }
      // A API já respondeu: vínculos, pendências e checkpoint entram juntos ou nada entra.
      const { added, updated, moves } = await this.atomic((client) =>
        this.ingest(project, tasks, found.items, checkpoint, client, actor),
      )
      await this.advance(project, moves)
      await this.verify(project, api)
      return { added, updated }
    })
  }

  // As verificações mudam sem alterar o PR, então cada sync relê as dos PRs abertos
  // vinculados (até 10), com ETag para não gastar cota quando nada mudou. O resultado
  // fica fora do histórico: não vira atividade.
  private async verify(project: Project, api: Api) {
    const { rows } = await this.pool.query<{ sha: string }>(
      `SELECT e.metadata->>'sha' AS sha FROM nexo_github_events e JOIN nexo_tasks t ON t.id=e."taskId"
       WHERE t."projectId"=$1 AND t."deletedAt" IS NULL AND e.kind='pr' AND e.state='open'
         AND e.metadata->>'sha' ~ '^[a-f0-9]{40}$'
         AND lower(split_part(e.url,'/',4)||'/'||split_part(e.url,'/',5))=lower($2)
       GROUP BY 1 ORDER BY max(e."createdAt") DESC LIMIT 10`,
      [project.id, project.repo],
    )
    let changed = 0
    try {
      for (const { sha } of rows) {
        const path = `repos/${project.repo}/commits/${sha}/`
        const runs = await api.read(path + 'check-runs?filter=latest&per_page=100', checkRuns, true)
        const status = await api.read(path + 'status?per_page=100', statuses, true)
        const result = rollup([
          ...runs.data.check_runs.map((c) => c.conclusion || c.status),
          ...status.data.statuses.map((s) => s.state),
        ])
        const update = await this.pool.query(
          `UPDATE nexo_github_events e SET checks=$3 FROM nexo_tasks t
           WHERE t.id=e."taskId" AND t."projectId"=$1 AND e.kind='pr' AND e.metadata->>'sha'=$2
             AND e.checks IS DISTINCT FROM $3`,
          [project.id, sha, result],
        )
        changed += update.rowCount ?? 0
      }
    } catch (error) {
      // Sem permissão, limite da API ou falha de rede: o cartão fica sem o sinal até a próxima sync.
      console.warn('[nexo] verificações do GitHub indisponíveis em %s: %s', project.repo, String(error))
    }
    if (changed) await this.pool.query("SELECT pg_notify('nexo_change',$1)", [project.id])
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
      const actor = this.store.currentActor()
      return this.atomic(async (client) => {
        await this.save(project, [{ taskId, ...details }], null, client, actor)
        const {
          rows: [row],
        } = await client.query<{ event: GitEvent }>(
          `SELECT to_jsonb(e)-'remoteUpdatedAt' AS event FROM nexo_github_events e WHERE "taskId"=$1 AND url=$2`,
          [taskId, details.url],
        )
        if (!row) throw Object.assign(new Error('A tarefa mudou. Confira o vínculo.'), { status: 409 })
        return row.event
      })
    })
  }
}
