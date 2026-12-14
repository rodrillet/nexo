import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Pool } from 'pg'
import type { Snapshot, Storage, Task } from './types.js'

export const repoName = /^[a-zA-Z0-9][\w-]*\/(?!\.{1,2}$)[\w.-]+$/
const remoteId = z.number().int().positive().safe()
const issueSpec = z.object({
  number: remoteId,
  title: z.string().trim().min(1),
  body: z.string().nullish(),
  state: z.enum(['open', 'closed']),
  comments: z.number().int().nonnegative().optional(),
  pull_request: z.unknown().optional(),
  created_at: z.iso.datetime({ offset: true }).optional(),
  closed_at: z.iso.datetime({ offset: true }).nullish(),
})
const commentSpec = z.object({
  id: remoteId,
  issue_url: z.string(),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullish(),
})
type Issue = z.infer<typeof issueSpec>

async function credentials() {
  if (process.env.NEXO_DISABLE_GITHUB === '1') return ''
  const env = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()
  if (env) return env
  try {
    const { stdout } = await promisify(execFile)('gh', ['auth', 'token', '--hostname', 'github.com'], {
      timeout: 5000,
    })
    return stdout.trim()
  } catch {
    return ''
  }
}

const signIn = 'Conecte o GitHub com gh auth login ou defina GITHUB_TOKEN.'
function apiError(status: number) {
  switch (status) {
    case 401:
      return new Error(signIn)
    case 404:
      return new Error('Recurso ausente ou sem acesso no GitHub. Confira o repositório e as permissões.')
    case 409:
    case 412:
      return new Error('A issue mudou no GitHub. Sincronize antes de publicar.')
    case 422:
      return new Error('O GitHub recusou os dados. Confira o conteúdo e se as issues estão habilitadas.')
    case 403:
    case 429:
      return new Error('Acesso negado ou limite de requisições do GitHub atingido.')
    default:
      return new Error(`Falha na API do GitHub (HTTP ${status}).`)
  }
}

// Paginação sempre na origem fixa. Nunca encaminhe o token a URLs de respostas.
type Cached = { data: unknown; etag: string | null; next: boolean; fetched: number }
const cache = new Map<string, Cached>()
class Api {
  constructor(private token: string) {}
  // Somente consultas do monitor. Nunca use cache para decidir uma gravação.
  async read<T>(path: string, spec: z.ZodType<T>, refresh: boolean) {
    const key = createHash('sha256').update(this.token).digest('hex') + ':' + path
    const old = cache.get(key)
    if (old && !refresh && Date.now() - old.fetched < 90000)
      return { data: spec.parse(old.data), next: old.next }
    const { data, headers } = await this.request(path, spec, 'GET', undefined, undefined, old)
    const next = !!headers.get('link')?.includes('rel="next"')
    if (cache.size >= 96) cache.delete(cache.keys().next().value!)
    cache.set(key, { data, etag: headers.get('etag'), next, fetched: Date.now() })
    return { data, next }
  }
  async request<T>(
    path: string,
    spec: z.ZodType<T>,
    method = 'GET',
    payload?: object,
    etag?: string | null,
    cached?: Cached,
  ) {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Nexo-Desktop',
    }
    if (cached?.etag) headers['If-None-Match'] = cached.etag
    if (this.token) headers.Authorization = 'Bearer ' + this.token
    else if (method !== 'GET') throw new Error(signIn)
    if (payload) headers['Content-Type'] = 'application/json'
    if (etag && !etag.startsWith('W/')) headers['If-Match'] = etag
    const response = await fetch('https://api.github.com/' + path, {
      method,
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    }).catch(() => {
      throw new Error(
        'Conexão com o GitHub interrompida. Confira o estado remoto antes de repetir uma publicação.',
      )
    })
    if (response.status === 304 && cached?.etag) {
      const validators = new Headers({ etag: cached.etag })
      if (cached.next) validators.set('link', 'rel="next"')
      return { data: spec.parse(cached.data), headers: validators }
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(apiError(response.status), {
        githubStatus: response.status,
        rateLimited:
          response.status === 429 ||
          response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after'),
      })
    }
    const parsed = spec.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new Error('Resposta inesperada do GitHub.')
    return { data: parsed.data, headers: response.headers }
  }

  /** Lê até maxPages. Se ainda houver próxima página, marca window.truncated para o chamador retomar. */
  async *pages<T>(path: string, spec: z.ZodType<T>, maxPages = Infinity, window?: { truncated: boolean }) {
    for (let page = 1; page <= maxPages; page++) {
      const { data, headers } = await this.request(path + '&per_page=100&page=' + page, z.array(spec))
      yield* data
      if (!headers.get('link')?.includes('rel="next"')) return
    }
    if (window) window.truncated = true
  }
}

export async function githubApi() {
  return new Api(await credentials())
}

function repoOf(snapshot: Snapshot, projectId: string) {
  const project = snapshot.projects.find((p) => p.id === projectId && !p.deletedAt)
  if (project?.locked)
    throw Object.assign(new Error('Desbloqueie o projeto antes de sincronizar.'), { status: 409 })
  const name = project?.repo
  if (!name || !repoName.test(name))
    throw new Error('Configure um repositório GitHub no formato dono/repositório.')
  return name
}
function taskOf(snapshot: Snapshot, taskId?: string) {
  const task = snapshot.tasks.find((t) => t.id === taskId)
  if (!task || task.deletedAt) throw new Error('Tarefa não encontrada.')
  if (task.locked) throw Object.assign(new Error('Desbloqueie a tarefa antes de publicar.'), { status: 409 })
  return task
}
function commentOf(snapshot: Snapshot, noteId: string) {
  const note = snapshot.notes.find((n) => n.id === noteId)
  if (!note || note.kind !== 'comment') throw new Error('Apenas comentários podem ser publicados no GitHub.')
  return note
}

function digest(title: string, body: string | null | undefined, closed: boolean) {
  return createHash('sha256')
    .update(JSON.stringify([title.trim(), (body ?? '').replace(/\r\n/g, '\n'), closed]))
    .digest('hex')
}
const localHash = (task: Task) => digest(task.title, task.description, task.status === 'done')
const remoteHash = (issue: Issue) => digest(issue.title, issue.body, issue.state === 'closed')
const issueLink = (repo: string, number: number) => ({
  number,
  url: `https://github.com/${repo}/issues/${number}`,
})

export class Github {
  constructor(private store: Storage & { pool?: Pool }) {}

  async status(): Promise<{ connected: boolean; login?: string }> {
    const token = await credentials()
    if (!token) return { connected: false }
    try {
      const { data } = await new Api(token).request('user', z.object({ login: z.string() }))
      return { connected: true, login: data.login }
    } catch {
      return { connected: false }
    }
  }

  async listRepos() {
    const token = await credentials()
    if (!token) throw new Error(signIn)
    const names = new Set<string>()
    for await (const repo of new Api(token).pages(
      'user/repos?sort=pushed&direction=desc',
      z.object({ full_name: z.string() }),
    )) {
      if (repoName.test(repo.full_name)) names.add(repo.full_name)
    }
    return [...names]
  }

  async pull({ projectId }: { projectId: string }) {
    return this.store.withGithubLock(projectId, async () => {
      const snapshot = await this.store.snapshot()
      const repo = repoOf(snapshot, projectId)
      const api = new Api(await credentials())
      // Uma issue na lixeira continua ocupando seu número no repositório.
      const ignored = new Set(
        this.store.pool
          ? (
              await this.store.pool.query<{ n: number }>(
                'SELECT "githubIssue" AS n FROM nexo_tasks WHERE "projectId"=$1 AND "deletedAt" IS NOT NULL AND "githubIssue" IS NOT NULL',
                [projectId],
              )
            ).rows.map((r) => r.n)
          : [],
      )
      const tasks = new Map(
        snapshot.tasks
          .filter((t) => t.projectId === projectId && t.githubIssue)
          .map((t) => [t.githubIssue, t]),
      )
      const result = { created: 0, updated: 0, comments: 0, conflicts: [] as number[] }
      const linked = new Map<number, string>()
      const path = `repos/${repo}/issues`
      let hasComments = false
      for await (const issue of api.pages(path + '?state=all&sort=created&direction=asc', issueSpec)) {
        if (issue.pull_request || linked.has(issue.number) || ignored.has(issue.number)) continue
        const task = tasks.get(issue.number)
        if (task?.locked || task?.deletedAt) {
          result.conflicts.push(issue.number)
          continue
        }
        const githubHash = remoteHash(issue)
        const changes = {
          title: issue.title,
          description: issue.body ?? '',
          status:
            issue.state === 'closed'
              ? ('done' as const)
              : !task || task.status === 'done'
                ? ('todo' as const)
                : task.status,
          githubHash,
          actor: 'GitHub',
          // Fechar a issue no GitHub é a verificação: o checklist acompanha.
          completeSteps: issue.state === 'closed',
        }
        if (!task) {
          const imported = await this.store.createTask(
            { projectId, githubIssue: issue.number, ...changes },
            undefined,
            {
              createdAt: issue.created_at,
              completedAt: issue.closed_at ?? undefined,
            },
          )
          linked.set(issue.number, imported.id)
          result.created++
        } else {
          linked.set(issue.number, task.id)
          // Três versões: remota, local e o último conteúdo comum.
          if (task.githubHash !== githubHash) {
            const local = localHash(task)
            if (local !== task.githubHash && local !== githubHash) {
              result.conflicts.push(issue.number)
            } else {
              await this.store.updateTask({ taskId: task.id, version: task.version, ...changes })
              result.updated++
            }
          }
        }
        if (issue.comments !== 0) hasComments = true
      }

      if (!hasComments) return result
      const linkedTasks = new Set(linked.values())
      const notes = new Map(
        snapshot.notes
          .filter((n) => linkedTasks.has(n.taskId) && n.githubCommentId)
          .map((n) => [n.githubCommentId, n]),
      )
      const prefix = `https://api.github.com/${path}/`.toLowerCase()
      for await (const comment of api.pages(path + '/comments?sort=created&direction=asc', commentSpec)) {
        const url = comment.issue_url.toLowerCase()
        if (!url.startsWith(prefix)) continue
        const taskId = linked.get(Number(url.slice(prefix.length)))
        const body = comment.body
        if (!taskId || !body?.trim()) continue
        const existing = notes.get(comment.id)
        if (existing?.taskId === taskId) {
          if (existing.body === body) continue
          await this.store.linkNote({ noteId: existing.id, githubCommentId: comment.id, body })
        } else {
          const note = await this.store.addNote({
            taskId,
            githubCommentId: comment.id,
            author: '@' + (comment.user?.login || 'ghost'),
            body,
            kind: 'comment',
          })
          notes.set(comment.id, note)
        }
        result.comments++
      }
      return result
    })
  }

  // Uma edição local durante o envio não deve apagar o vínculo nem a alteração.
  private async remember(task: Task, issue: Issue) {
    const save = (version: number) =>
      this.store.updateTask({
        taskId: task.id,
        version,
        githubIssue: issue.number,
        githubHash: remoteHash(issue),
        actor: 'GitHub',
      })
    try {
      await save(task.version)
    } catch (error) {
      const latest = taskOf(await this.store.snapshot(), task.id)
      if (latest.version === task.version || latest.githubIssue !== task.githubIssue) throw error
      await save(latest.version)
    }
  }

  async publish({ taskId }: { taskId: string }) {
    const { projectId } = taskOf(await this.store.snapshot(), taskId)
    return this.store.withGithubLock(projectId, async () => {
      const snapshot = await this.store.snapshot()
      const repo = repoOf(snapshot, projectId)
      const task = taskOf(snapshot, taskId)
      const token = await credentials()
      if (!token) throw new Error(signIn)
      const api = new Api(token)
      const path = `repos/${repo}/issues`
      const fields = { title: task.title, body: task.description }
      const state = task.status === 'done' ? 'closed' : 'open'
      let issue: Issue
      if (task.githubIssue) {
        const itemPath = path + '/' + task.githubIssue
        const { data, headers } = await api.request(itemPath, issueSpec)
        if (data.pull_request || data.number !== task.githubIssue)
          throw new Error('Vínculo de issue inválido.')
        issue = data
        if (remoteHash(issue) !== localHash(task)) {
          if (remoteHash(issue) !== task.githubHash)
            throw new Error(`A issue #${issue.number} mudou no GitHub. Sincronize e confira as duas versões.`)
          issue = (await api.request(itemPath, issueSpec, 'PATCH', { ...fields, state }, headers.get('etag')))
            .data
        }
      } else {
        issue = (await api.request(path, issueSpec, 'POST', fields)).data
        // Issues nascem abertas. Preserve o vínculo mesmo se o fechamento falhar.
        if (state === 'closed' && issue.state === 'open') {
          try {
            issue = (await api.request(path + '/' + issue.number, issueSpec, 'PATCH', { state })).data
          } catch (error) {
            await this.remember(task, issue)
            throw error
          }
        }
      }
      if (task.githubHash !== remoteHash(issue) || !task.githubIssue) await this.remember(task, issue)
      return issueLink(repo, issue.number)
    })
  }

  async publishComment({ noteId }: { noteId: string }) {
    const first = await this.store.snapshot()
    const { projectId } = taskOf(first, commentOf(first, noteId).taskId)
    return this.store.withGithubLock(projectId, async () => {
      const snapshot = await this.store.snapshot()
      const repo = repoOf(snapshot, projectId)
      const note = commentOf(snapshot, noteId)
      const task = taskOf(snapshot, note.taskId)
      if (!task.githubIssue) throw new Error('Publique a tarefa como issue primeiro.')
      let id = note.githubCommentId
      if (!id) {
        const api = new Api(await credentials())
        const { data } = await api.request(
          `repos/${repo}/issues/${task.githubIssue}/comments`,
          z.object({ id: remoteId }),
          'POST',
          { body: note.body },
        )
        id = data.id
        await this.store.linkNote({ noteId, githubCommentId: id })
      }
      const link = issueLink(repo, task.githubIssue)
      return { ...link, url: link.url + '#issuecomment-' + id }
    })
  }
}
