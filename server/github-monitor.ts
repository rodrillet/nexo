import { z } from 'zod'
import type { Store } from './store.js'
import { githubApi, repoName } from './github.js'

const id = z.number().int().positive().safe()
const total = z.number().int().nonnegative()
const date = z.iso.datetime({ offset: true })
const sha = z.string().regex(/^[a-f0-9]{40}$/i)
const user = z.object({ login: z.string() })
const repoSpec = z.object({ default_branch: z.string(), archived: z.boolean() })
const runsSpec = z.object({
  workflow_runs: z.array(
    z.object({
      id,
      name: z.string().nullish(),
      display_title: z.string().nullish(),
      head_sha: sha,
      head_branch: z.string().nullable(),
      status: z.string(),
      conclusion: z.string().nullish(),
      created_at: date,
      updated_at: date,
      run_started_at: date.nullish(),
      pull_requests: z.array(z.object({ number: id })).optional(),
    }),
  ),
})
const checksSpec = z.object({
  check_runs: z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullish() })),
})
const statusSpec = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string() })) })
const releasesSpec = z.array(
  z.object({
    name: z.string().nullable(),
    draft: z.boolean(),
    tag_name: z.string(),
    published_at: date.nullish(),
    prerelease: z.boolean(),
  }),
)
const milestonesSpec = z.array(
  z.object({
    number: id,
    title: z.string(),
    due_on: date.nullish(),
    open_issues: total,
    closed_issues: total,
  }),
)
const issuesSpec = z.array(
  z.object({
    number: id,
    title: z.string(),
    updated_at: date,
    draft: z.boolean().optional(),
    pull_request: z.unknown().optional(),
    labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  }),
)
const prSpec = z.object({
  number: id,
  title: z.string(),
  head: z.object({ ref: z.string(), sha }),
  base: z.object({ ref: z.string() }),
  additions: total,
  deletions: total,
  changed_files: total,
  commits: total,
  mergeable: z.boolean().nullish(),
  state: z.string(),
  draft: z.boolean().optional(),
  merged_at: date.nullish(),
  requested_reviewers: z.array(user).nullish(),
  requested_teams: z.array(z.object({ slug: z.string() })).nullish(),
})
const reviewsSpec = z.array(
  z.object({
    id,
    user: user.nullish(),
    submitted_at: date.nullish(),
    state: z.string(),
    commit_id: sha.nullish(),
  }),
)

export type Check = { name: string; state: string; source: 'checks' | 'status' }
export type Warning = { area: string; message: string }
type Source = Awaited<ReturnType<typeof githubApi>>
type Lookup = { projectId: string; refresh?: boolean }
export type Overview = Awaited<ReturnType<GithubMonitor['overview']>>
export type PullDetails = Awaited<ReturnType<GithubMonitor['reviews']>>

// Leituras sequenciais. Escopos independentes impedem que uma conta sem
// acesso a Actions perca também os dados autorizados de issues ou releases.
class Reader {
  readonly warnings: Warning[] = []
  private quota = false
  constructor(
    private api: Source,
    readonly path: string,
    private refresh: boolean,
  ) {}
  async page<T>(area: string, path: string, spec: z.ZodType<T>) {
    if (this.quota) return
    try {
      const { data, next } = await this.api.read(this.path + path, spec, this.refresh)
      return { data, next }
    } catch (e) {
      if (e instanceof Error && 'rateLimited' in e && e.rateLimited) {
        this.quota = true
        this.warnings.push({ area, message: 'Limite da API atingido. Consultas restantes pausadas.' })
      } else if (
        e instanceof Error &&
        'githubStatus' in e &&
        [403, 404, 409, 410].includes(Number(e.githubStatus))
      ) {
        this.warnings.push({ area, message: 'Recurso indisponível ou leitura sem permissão.' })
      } else throw e
    }
  }
  async get<T>(area: string, path: string, spec: z.ZodType<T>, limit = true) {
    const result = await this.page(area, path, spec)
    if (limit && result?.next)
      this.warnings.push({ area, message: 'A amostra cobre apenas a primeira página.' })
    return result?.data
  }
  async checks(ref: string) {
    const checks = await this.get(
      'Checks',
      '/commits/' + ref + '/check-runs?filter=latest&per_page=100',
      checksSpec,
    )
    const statuses = await this.get('Status', '/commits/' + ref + '/status?per_page=100', statusSpec)
    const rows: Check[] = []
    for (const c of checks?.check_runs ?? [])
      rows.push({ name: c.name, state: c.conclusion || c.status, source: 'checks' })
    for (const s of statuses?.statuses ?? []) rows.push({ name: s.context, state: s.state, source: 'status' })
    return rows
  }
}
const failures = new Set(['failure', 'error', 'timed_out', 'action_required', 'startup_failure'])
const failed = (entries: Check[]) => entries.filter((c) => failures.has(c.state)).map((c) => c.name)

export class GithubMonitor {
  constructor(private store: Pick<Store, 'listProjects'>) {}
  private async source({ projectId, refresh = false }: Lookup) {
    const repo = (await this.store.listProjects()).find((p) => p.id === projectId && !p.deletedAt)?.repo
    if (!repo || !repoName.test(repo))
      throw Object.assign(new Error('Vincule um repositório a este projeto.'), { status: 400 })
    const api = await githubApi(),
      path = 'repos/' + repo
    return { api, path, repo, base: 'https://github.com/' + repo, reader: new Reader(api, path, refresh) }
  }

  async overview(input: Lookup) {
    const { api, path, base, repo, reader } = await this.source(input)
    const { data: info } = await api.read(path, repoSpec, !!input.refresh)
    const head = await reader.get('Branch padrão', '/commits?per_page=1', z.array(z.object({ sha })), false)
    const ref = head?.[0]?.sha
    const checks = ref ? await reader.checks(ref) : []
    const runs = await reader.get('Actions', '/actions/runs?per_page=30', runsSpec)
    const milestones = await reader.get(
      'Marcos',
      '/milestones?state=open&sort=due_on&direction=asc&per_page=30',
      milestonesSpec,
    )
    const releases = await reader.get('Versões', '/releases?per_page=10', releasesSpec)
    const items = await reader.get(
      'Issues e PRs',
      '/issues?state=open&sort=updated&direction=desc&per_page=100',
      issuesSpec,
    )
    const workflows =
      runs?.workflow_runs.map((r) => ({
        id: r.id,
        title: r.name || r.display_title || 'Workflow',
        state: r.conclusion || r.status,
        branch: r.head_branch,
        sha: r.head_sha,
        prs: r.pull_requests?.map((p) => p.number) ?? [],
        createdAt: r.created_at,
        seconds:
          r.run_started_at && r.status === 'completed'
            ? Math.max(0, Math.round((Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000))
            : null,
        url: base + '/actions/runs/' + r.id,
      })) ?? []
    const goals =
      milestones?.map((m) => ({
        title: m.title,
        due: m.due_on ?? null,
        open: m.open_issues,
        done: m.closed_issues,
        url: base + '/milestone/' + m.number,
        late: !!m.due_on && m.open_issues > 0 && Date.parse(m.due_on) < Date.now(),
      })) ?? []
    const backlog =
      items?.map((r) => ({
        number: r.number,
        title: r.title,
        kind: r.pull_request ? ('pr' as const) : ('issue' as const),
        draft: r.draft ?? false,
        labels: r.labels.map((l) => (typeof l === 'string' ? l : l.name)),
        updatedAt: r.updated_at,
        url: base + (r.pull_request ? '/pull/' : '/issues/') + r.number,
      })) ?? []
    return {
      repo,
      branch: info.default_branch,
      sha: ref ?? null,
      archived: info.archived,
      checks,
      workflows,
      goals,
      backlog,
      releases:
        releases
          ?.filter((r) => !r.draft && r.published_at)
          .map((r) => ({
            title: r.name || r.tag_name,
            tag: r.tag_name,
            publishedAt: r.published_at!,
            prerelease: r.prerelease,
            url: base + '/releases/tag/' + encodeURIComponent(r.tag_name),
          })) ?? [],
      alerts: {
        checks: failed(checks),
        workflows: workflows.filter((w) => failures.has(w.state)).length,
        overdue: goals.filter((m) => m.late).length,
      },
      warnings: reader.warnings,
    }
  }

  async reviews(input: Lookup & { number: number }) {
    const number = id.parse(input.number)
    const { api, path, base, repo, reader } = await this.source(input)
    const route = '/pulls/' + number
    const { data: pr } = await api.read(path + route, prSpec, !!input.refresh)
    if (pr.number !== number) throw new Error('A API retornou outro pull request.')
    const checks = await reader.checks(pr.head.sha)
    const decisions = new Map<
      string,
      { name: string; decision: string; at: string; current: boolean; url: string }
    >()
    let complete = false
    for (let page = 1; page <= 3; page++) {
      const result = await reader.page('Revisões', route + '/reviews?per_page=100&page=' + page, reviewsSpec)
      if (!result) break
      const { data: reviews, next } = result
      for (const review of reviews) {
        const reviewer = review.user?.login
        if (!reviewer || !review.submitted_at || review.state === 'PENDING') continue
        if (
          review.state === 'COMMENTED' &&
          decisions.has(reviewer) &&
          decisions.get(reviewer)?.decision !== 'COMMENTED'
        )
          continue
        decisions.set(reviewer, {
          name: reviewer,
          decision: review.state,
          at: review.submitted_at,
          current: review.commit_id === pr.head.sha,
          url: base + '/pull/' + number + '#pullrequestreview-' + review.id,
        })
      }
      if (!next) {
        complete = true
        break
      }
    }
    if (!complete && !reader.warnings.some((w) => w.area === 'Revisões' || w.message.startsWith('Limite')))
      reader.warnings.push({
        area: 'Revisões',
        message: 'Mais de 300 revisões. Confira a decisão mais recente no GitHub.',
      })
    const reviews = complete ? [...decisions.values()] : []
    return {
      repo,
      number,
      title: pr.title,
      state: pr.merged_at ? 'merged' : pr.draft && pr.state === 'open' ? 'draft' : pr.state,
      head: pr.head.ref,
      base: pr.base.ref,
      sha: pr.head.sha,
      mergeable: pr.mergeable ?? null,
      additions: pr.additions,
      deletions: pr.deletions,
      files: pr.changed_files,
      commits: pr.commits,
      requested: [
        ...(pr.requested_reviewers?.map((u) => u.login) ?? []),
        ...(pr.requested_teams?.map((t) => t.slug) ?? []),
      ],
      checks,
      reviews,
      warnings: reader.warnings,
      alerts: {
        checks: failed(checks),
        changes: reviews.filter((r) => r.decision === 'CHANGES_REQUESTED').map((r) => r.name),
      },
    }
  }
}
