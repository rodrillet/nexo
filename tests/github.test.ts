import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Github } from '../server/github.js'
import type { Storage, Task, Note, Project } from '../server/types.js'

const repo = 'example/aurora'
const projectId = 'p1'
const path = '/repos/' + repo + '/issues'
const issue = { number: 12, title: 'Importar projetos', state: 'open', body: 'Via arquivo', comments: 1 }
const comment = {
  issue_url: 'https://api.github.com' + path + '/12',
  id: 3000000999,
  body: 'Aprovado',
  user: { login: 'bruna' },
}

function fixture(t: TestContext) {
  const previous = process.env.GITHUB_TOKEN
  process.env.GITHUB_TOKEN = 'fake-test-token'
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = previous
  })
  const tasks: Task[] = []
  const notes: Note[] = []
  const project = { id: projectId, repo } as Project
  const store: Pick<
    Storage,
    'createTask' | 'updateTask' | 'snapshot' | 'withGithubLock' | 'addNote' | 'linkNote'
  > = {
    async snapshot() {
      return structuredClone({ projects: [project], tasks, notes, activity: [] })
    },
    async withGithubLock(id, fn) {
      assert.equal(id, projectId)
      return fn()
    },
    async createTask(input, _creationId, origin) {
      const task = {
        ...(origin?.completedAt && { completedAt: origin.completedAt }),
        id: 't' + tasks.length,
        description: '',
        version: 1,
        status: 'todo',
        githubHash: null,
        githubIssue: null,
        ...input,
      } as Task
      tasks.push(task)
      return task
    },
    async updateTask({ taskId, version, ...patch }) {
      const task = tasks.find((item) => item.id === taskId)!
      if (task.version !== version) throw new Error('Conflito de edição')
      return Object.assign(task, patch, { version: version + 1 })
    },
    async addNote(input) {
      const note = { id: 'n' + notes.length, kind: 'comment', githubCommentId: null, ...input } as Note
      notes.push(note)
      return note
    },
    async linkNote({ noteId, ...patch }) {
      const note = notes.find((item) => item.id === noteId)!
      return Object.assign(note, patch)
    },
  }
  const responses: Response[] = []
  const calls: {
    url: URL
    method?: string
    headers: Headers
    body?: unknown
    redirect?: string
    signal?: AbortSignal | null
  }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({
      url: new URL(url),
      method: options.method,
      headers: new Headers(options.headers),
      body: options.body ? JSON.parse(String(options.body)) : undefined,
      redirect: options.redirect,
      signal: options.signal,
    })
    return responses.shift() ?? Promise.reject(new Error(process.env.GITHUB_TOKEN))
  })
  const send = (value: unknown, status = 200, headers?: HeadersInit) =>
    responses.push(Response.json(value, { status, headers }))
  return { github: new Github(store as Storage), project, store, tasks, notes, send, calls }
}

test('status e repositórios usam a conta do GitHub e não encaminham tokens ao link de paginação', async (t) => {
  const { github, send, calls } = fixture(t)
  send({ login: 'bruna' })
  assert.deepEqual(await github.status(), { connected: true, login: 'bruna' })
  send([{ full_name: repo }], 200, { link: '<https://outro.example/>; rel="next"' })
  send([{ full_name: 'example/sdk' }])
  assert.deepEqual(await github.listRepos(), [repo, 'example/sdk'])
  assert.equal(calls[2].url.searchParams.get('page'), '2')
  for (const request of calls) {
    assert.equal(request.url.origin, 'https://api.github.com')
    assert.equal(request.headers.get('authorization'), 'Bearer fake-test-token')
    assert.equal(request.redirect, 'error')
    assert.ok(request.signal)
  }
})

test('pull ignora PRs, pagina, evita duplicação e preserva a etapa enquanto a issue estiver aberta', async (t) => {
  const { github, send, tasks, notes, calls } = fixture(t)
  send([{ ...issue, number: 42, pull_request: { url: 'https://example.com' } }], 200, {
    link: '<https://api.github.com/>; rel="next"',
  })
  send([issue])
  send([comment, { ...comment, id: 42, issue_url: comment.issue_url.replace('/12', '/42') }])
  assert.deepEqual(await github.pull({ projectId }), { created: 1, updated: 0, comments: 1, conflicts: [] })
  assert.equal(calls[1].url.pathname, path)
  assert.equal(calls[2].url.pathname, path + '/comments')
  assert.equal(tasks[0].githubIssue, 12)
  assert.equal(notes[0].author, '@bruna')
  assert.equal(notes[0].githubCommentId, comment.id)
  tasks[0].status = 'review'
  send([issue])
  send([comment])
  assert.deepEqual(await github.pull({ projectId }), { created: 0, updated: 0, comments: 0, conflicts: [] })
  send([{ ...issue, title: 'Nova demanda' }])
  send([{ ...comment, body: 'Conferido' }])
  assert.deepEqual(await github.pull({ projectId }), { created: 0, updated: 1, comments: 1, conflicts: [] })
  assert.equal(tasks[0].status, 'review')
  assert.equal(tasks[0].title, 'Nova demanda')
  assert.equal(notes[0].body, 'Conferido')
  assert.equal(notes.length, 1)
  for (const state of ['closed', 'open']) {
    send([{ ...issue, comments: 0, state }])
    await github.pull({ projectId })
    assert.equal(tasks[0].status, state === 'closed' ? 'done' : 'todo')
  }
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('pull importa issue fechada com a data real de conclusão e etapas verificadas', async (t) => {
  const { github, send, tasks } = fixture(t)
  const closedAt = '2026-03-02T10:00:00Z'
  send([{ ...issue, comments: 0, state: 'closed', created_at: '2026-03-01T10:00:00Z', closed_at: closedAt }])
  await github.pull({ projectId })
  assert.equal(tasks[0].status, 'done')
  assert.equal(tasks[0].completedAt, closedAt)
  assert.equal((tasks[0] as Task & { completeSteps?: boolean }).completeSteps, true)
})

test('pull e publicação protegem alterações independentes nas duas pontas', async (t) => {
  const { github, send, tasks, calls } = fixture(t)
  send([{ ...issue, comments: 0 }])
  await github.pull({ projectId })
  tasks[0].title = 'Edição local'
  send([{ ...issue, comments: 0 }])
  assert.equal((await github.pull({ projectId })).updated, 0)
  assert.equal(tasks[0].title, 'Edição local')
  const changed = { ...issue, comments: 0, title: 'Edição remota' }
  send([changed])
  assert.deepEqual((await github.pull({ projectId })).conflicts, [issue.number])
  assert.equal(tasks[0].title, 'Edição local')
  send(changed)
  await assert.rejects(github.publish({ taskId: 't0' }), /mudou no GitHub/)
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('publicação explícita cria issue e envia somente título, descrição e estado', async (t) => {
  const { github, send, calls, store } = fixture(t)
  const task = await store.createTask({
    projectId,
    title: issue.title,
    description: issue.body,
    handoff: 'Contexto privado',
  })
  send(issue)
  assert.deepEqual(await github.publish({ taskId: task.id }), {
    number: 12,
    url: 'https://github.com/' + repo + '/issues/12',
  })
  assert.equal(task.githubIssue, issue.number)
  assert.deepEqual(calls[0].body, { title: issue.title, body: issue.body })
  task.status = 'done'
  const closed = { ...issue, state: 'closed' }
  send(issue, 200, { etag: '"abc"' })
  send(closed)
  await github.publish({ taskId: task.id })
  assert.equal(calls[2].method, 'PATCH')
  assert.equal(calls[2].headers.get('if-match'), '"abc"')
  assert.deepEqual(calls[2].body, { title: issue.title, body: issue.body, state: 'closed' })
  send(closed)
  await github.publish({ taskId: task.id })
  assert.equal(calls.length, 4)
  assert.equal(calls[3].method, 'GET')
})

test('comentários só são enviados uma vez e análises ficam no Nexo', async (t) => {
  const { github, store, calls, send } = fixture(t)
  const task = await store.createTask({ projectId, title: issue.title, githubIssue: 12 })
  const input = { taskId: task.id, author: 'Agente', body: 'Validado' }
  const analysis = await store.addNote({ ...input, kind: 'analysis' })
  await assert.rejects(github.publishComment({ noteId: analysis.id }), /comentários/)
  const note = await store.addNote(input)
  send({ id: comment.id })
  const posted = await github.publishComment({ noteId: note.id })
  assert.ok(posted.url.endsWith('#issuecomment-' + comment.id))
  assert.deepEqual(await github.publishComment({ noteId: note.id }), posted)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url.pathname, path + '/12/comments')
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(calls[0].body, { body: input.body })
})

test('se o fechamento falhar, um novo envio retoma a issue já aberta', async (t) => {
  const { github, store, send, calls } = fixture(t)
  const task = await store.createTask({
    projectId,
    title: issue.title,
    description: issue.body,
    status: 'done',
  })
  send(issue)
  send({}, 403)
  await assert.rejects(github.publish({ taskId: task.id }), /Acesso negado/)
  assert.equal(task.githubIssue, issue.number)
  send(issue)
  send({ ...issue, state: 'closed' })
  await github.publish({ taskId: task.id })
  assert.deepEqual(
    calls.map((c) => c.method),
    ['POST', 'PATCH', 'GET', 'PATCH'],
  )
})

test('URL de projeto inválida não chega ao GitHub e erros não expõem o token', async (t) => {
  const { github, send, calls, project } = fixture(t)
  project.repo = 'example/..'
  await assert.rejects(github.pull({ projectId }), /repositório/)
  assert.equal(calls.length, 0)
  project.repo = repo
  send({ message: 'fake-test-token' }, 401)
  await assert.rejects(github.pull({ projectId }), /gh auth login/)
  send({ message: 'fake-test-token' }, 403)
  await assert.rejects(github.pull({ projectId }), (error) => !String(error).includes('fake-test-token'))
  assert.deepEqual(await github.status(), { connected: false })
})

test('uma edição local durante a publicação sobrevive e fica pendente para novo envio', async (t) => {
  const { github, store, send, calls } = fixture(t)
  const task = await store.createTask({ projectId, title: issue.title, description: issue.body })
  const update = store.updateTask
  let first = true
  store.updateTask = async (patch) => {
    if (first) {
      first = false
      await update({ taskId: task.id, version: task.version, title: 'Edição simultânea' })
    }
    return update(patch)
  }
  send(issue)
  await github.publish({ taskId: task.id })
  assert.equal(task.githubIssue, issue.number)
  assert.equal(task.title, 'Edição simultânea')
  send([{ ...issue, comments: 0 }])
  assert.equal((await github.pull({ projectId })).updated, 0)
  send(issue)
  send({ ...issue, title: task.title })
  await github.publish({ taskId: task.id })
  assert.deepEqual(
    calls.map((c) => c.method),
    ['POST', 'GET', 'GET', 'PATCH'],
  )
})

test('Bloqueio impede envio de issue ou comentário antes da chamada externa', async (t) => {
  const { github, store, calls, project } = fixture(t)
  const task = await store.createTask({ projectId, title: issue.title, githubIssue: 12 })
  const note = await store.addNote({ taskId: task.id, author: 'Agente', body: 'Interno' })
  task.locked = true
  await assert.rejects(github.publish({ taskId: task.id }), /Desbloqueie/)
  await assert.rejects(github.publishComment({ noteId: note.id }), /Desbloqueie/)
  task.locked = false
  project.locked = true
  await assert.rejects(github.pull({ projectId }), /Desbloqueie/)
  assert.equal(calls.length, 0)
})
