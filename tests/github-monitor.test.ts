import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { GithubMonitor } from '../server/github-monitor.js'
import type { Project } from '../server/types.js'

const sha = 'a'.repeat(40),
  created = '2026-01-22T09:00:00Z'
const projectId = 'abc'
function fixture(t: TestContext) {
  const old = process.env.GITHUB_TOKEN
  process.env.GITHUB_TOKEN = 'fake-' + t.name
  t.after(() => {
    if (old === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = old
  })
  const project = { id: projectId, repo: 'org/produto' } as Project
  const monitor = new GithubMonitor({ listProjects: async () => [project] })
  const requests: string[] = []
  const responses = new Map<string, unknown>([
    ['', { default_branch: 'principal', archived: false }],
    ['/commits?per_page=1', [{ sha }]],
    [
      '/commits/' + sha + '/check-runs?filter=latest&per_page=100',
      { check_runs: [{ name: 'Testes', status: 'completed', conclusion: 'failure' }] },
    ],
    ['/commits/' + sha + '/status?per_page=100', { statuses: [{ context: 'Lint', state: 'success' }] }],
    [
      '/actions/runs?per_page=30',
      {
        workflow_runs: [
          {
            id: 99,
            status: 'completed',
            conclusion: 'failure',
            head_sha: sha,
            head_branch: 'main',
            name: 'Validação',
            created_at: created,
            updated_at: '2026-01-22T09:02:30Z',
            run_started_at: created,
          },
        ],
      },
    ],
    [
      '/milestones?state=open&sort=due_on&direction=asc&per_page=30',
      [{ number: 9, title: 'Marco', open_issues: 3, closed_issues: 4, due_on: '2001-01-22T00:00:00Z' }],
    ],
    [
      '/releases?per_page=10',
      [
        { name: 'Interno', draft: true, prerelease: false, tag_name: 'v5' },
        { name: 'Estável', draft: false, prerelease: false, tag_name: 'v1/linux', published_at: created },
      ],
    ],
    [
      '/issues?state=open&sort=updated&direction=desc&per_page=100',
      [
        { title: 'Corrigir', number: 23, labels: [{ name: 'bug' }, 'backend'], updated_at: created },
        { title: 'PR', number: 24, pull_request: {}, updated_at: created, labels: [] },
      ],
    ],
    [
      '/pulls/24',
      {
        title: 'PR',
        number: 24,
        head: { sha, ref: 'feature/teste' },
        base: { ref: 'main' },
        state: 'open',
        additions: 20,
        deletions: 4,
        changed_files: 3,
        commits: 2,
        requested_reviewers: [{ login: 'alex' }],
      },
    ],
    [
      '/pulls/24/reviews?per_page=100&page=1',
      [
        { id: 1, state: 'CHANGES_REQUESTED', submitted_at: created, user: { login: 'anne' } },
        { id: 2, state: 'APPROVED', submitted_at: created, user: { login: 'anne' }, commit_id: sha },
        { id: 3, state: 'COMMENTED', submitted_at: created, user: { login: 'anne' } },
        { id: 4, state: 'CHANGES_REQUESTED', submitted_at: created, user: { login: 'lucas' } },
        { id: 5, state: 'PENDING', submitted_at: created, user: { login: 'emily' } },
      ],
    ],
  ])
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const prefix = 'https://api.github.com/repos/org/produto'
    assert.ok(url.startsWith(prefix))
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    const route = url.slice(prefix.length)
    requests.push(route)
    const data = responses.get(route)
    assert.ok(data, 'Rota desconhecida ' + route)
    if (data instanceof Response) return data
    if (new Headers(options.headers).get('If-None-Match') === 'W/"123"')
      return new Response(null, { status: 304 })
    return Response.json(data, { headers: { etag: 'W/"123"' } })
  })
  return { project, monitor, responses, requests }
}

test('O monitor agrega riscos e revalida leituras com ETag, sem publicar dados', async (t) => {
  const { monitor, requests } = fixture(t)
  const repo = await monitor.overview({ projectId })
  assert.deepEqual(repo.alerts, { checks: ['Testes'], workflows: 1, overdue: 1 })
  assert.equal(repo.workflows[0].seconds, 150)
  assert.deepEqual(
    repo.backlog.map((i) => i.kind),
    ['issue', 'pr'],
  )
  assert.deepEqual(repo.backlog[0].labels, ['bug', 'backend'])
  assert.deepEqual(
    repo.releases.map((r) => r.url),
    ['https://github.com/org/produto/releases/tag/v1%2Flinux'],
  )
  assert.equal(repo.checks.length, 2)
  assert.equal(requests.length, 8)
  assert.deepEqual(await monitor.overview({ projectId }), repo)
  assert.equal(requests.length, 8)
  assert.deepEqual(await monitor.overview({ projectId, refresh: true }), repo)
  assert.equal(requests.length, 16)
})

test('PR mostra a última decisão por revisor e o SHA correspondente', async (t) => {
  const { monitor } = fixture(t)
  const detail = await monitor.reviews({ projectId, number: 24 })
  assert.deepEqual(detail.requested, ['alex'])
  assert.deepEqual(
    detail.reviews.map((r) => [r.name, r.decision, r.current]),
    [
      ['anne', 'APPROVED', true],
      ['lucas', 'CHANGES_REQUESTED', false],
    ],
  )
  assert.deepEqual(detail.alerts, { changes: ['lucas'], checks: ['Testes'] })
})

test('Falta de permissão em Actions não oculta os marcos e o limite de requisições interrompe a fila', async (t) => {
  const { monitor, responses, requests } = fixture(t)
  responses.set('/actions/runs?per_page=30', Response.json({}, { status: 403 }))
  const partial = await monitor.overview({ projectId })
  assert.equal(partial.warnings[0].area, 'Actions')
  assert.equal(partial.goals.length, 1)
  requests.length = 0
  responses.set('/actions/runs?per_page=30', Response.json({}, { status: 429 }))
  const limited = await monitor.overview({ projectId, refresh: true })
  assert.equal(requests.length, 5)
  assert.match(limited.warnings[0].message, /Limite/)
})

test('Projeto sem repositório e referências inválidas falham antes da requisição', async (t) => {
  const { monitor, project, requests } = fixture(t)
  project.repo = null
  await assert.rejects(monitor.overview({ projectId }), { status: 400 })
  await assert.rejects(monitor.reviews({ projectId, number: 0 }))
  assert.equal(requests.length, 0)
})
