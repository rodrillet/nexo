import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { GithubEvents, rollup } from '../server/github-events.js'
import { Store } from '../server/store.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL
const repo = 'org/Aurora'
const root = 'https://github.com/' + repo
const timestamp = new Date(Date.now() - 60000).toISOString()
const common = { user: { login: 'maia' }, created_at: timestamp, updated_at: timestamp }
const issue = { ...common, title: 'Exportação', state: 'open', number: 42 }
const pr = {
  ...common,
  title: 'Evitar IDs repetidos',
  number: 84,
  head: { ref: 'feature/orb-02-ids' },
  labels: [{ name: 'backend' }],
  milestone: { title: 'Ciclo 1' },
  requested_reviewers: [{ login: 'ana' }],
  state: 'open',
}
const message = { ...common, id: 555, body: 'Aprovado', html_url: root + '/issues/42#issuecomment-555' }
const review = { ...common, id: 777, body: 'Corrigir', html_url: root + '/pull/84#discussion_r777' }
function commit(prefix: string, body: string) {
  return {
    sha: prefix.repeat(40),
    author: { login: 'anna' },
    commit: { message: body, committer: { date: timestamp, name: 'Anna' } },
  }
}
const first = commit('a', 'Migração\n\nCloses #42')
const second = commit('b', 'feat(ORB-2): exportar dados ORB-02')

test(
  'Atividade GitHub usa PostgreSQL real e respostas simuladas da API',
  {
    skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para o banco local de testes.',
  },
  async (t) => {
    const namespace = 'nexo_gh_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    const pool = new Pool({ connectionString, options: '-c search_path=' + namespace })
    const store = new Store(pool)
    const github = new GithubEvents(pool, store)
    const token = process.env.GITHUB_TOKEN
    process.env.GITHUB_TOKEN = 'fake-test-token'
    t.after(async () => {
      if (token === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = token
      await pool.end()
      await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      await admin.end()
    })
    const responses = new Map<string, unknown>()
    const requests: URL[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      const target = new URL(url)
      assert.equal(target.origin, 'https://api.github.com')
      assert.equal(options.method, 'GET')
      assert.equal(options.redirect, 'error')
      assert.equal(options.body, undefined)
      const prefix = '/repos/' + repo + '/'
      assert.ok(target.pathname.startsWith(prefix))
      requests.push(target)
      const endpoint = target.pathname.slice(prefix.length)
      const data = responses.get(endpoint)
      if (typeof data === 'function') return (data as (u: URL) => Response)(target)
      if (data instanceof Response) return data
      return data === undefined ? Response.json({}, { status: 404 }) : Response.json(data)
    })

    await store.migrate()
    await Promise.all([github.migrate(), github.migrate()])
    const { id: projectId } = await store.createProject({ name: 'Teste', key: 'ORB', repo })
    const { id: taskId } = await store.createTask({
      projectId,
      title: 'Corrigir exportação',
      githubIssue: 42,
    })
    const { id: other } = await store.createTask({ projectId, title: 'Rever IDs' })
    const observer = await admin.connect()
    const notifications: string[] = []
    await observer.query('LISTEN nexo_change')
    observer.on('notification', ({ payload }) => {
      if (payload === projectId) notifications.push(payload)
    })
    try {
      await t.test('Relaciona chave, #issue vinculada, branch, corpo do PR e comentários', async () => {
        responses.set('issues', [issue, { ...pr, pull_request: {} }])
        responses.set('pulls', [pr, { ...pr, number: 87, head: { ref: 'patch' }, body: 'Resolves #42' }])
        responses.set('commits', [first, second, commit('c', 'XORB-1 ORB-20 ORB-1a other/repo#42 #2')])
        responses.set('issues/comments', [message])
        responses.set('pulls/comments', [review])
        assert.deepEqual(await github.sync({ projectId }), { added: 7, updated: 0 })
        const rows = await github.list({ projectId })
        const kinds = (id: string) =>
          rows
            .filter((r) => r.taskId === id)
            .map((r) => r.kind + ' ' + r.ref)
            .sort()
        assert.deepEqual(kinds(taskId), ['comment #42', 'commit aaaaaaa', 'issue #42', 'pr #87'])
        assert.deepEqual(kinds(other), ['comment #84', 'commit bbbbbbb', 'pr #84'])
        const details = rows.find((r) => r.kind === 'pr' && r.ref === '#84')?.metadata
        assert.deepEqual(details?.labels, ['backend'])
        assert.equal(details?.milestone, 'Ciclo 1')
        assert.deepEqual(details?.requested, ['ana'])
        assert.equal(requests.length, 5)
        assert.equal(requests.filter((r) => r.pathname.endsWith('/commits')).length, 1)
        assert.equal((await store.snapshot()).activity.filter((a) => a.actor === 'GitHub').length, 7)
        assert.ok(Date.now() - Date.parse(requests[0].searchParams.get('since')!) > 29 * 86400000)
        await observer.query('SELECT 1')
        assert.equal(notifications.length, 1)
      })

      await t.test('Rodadas iguais não duplicam eventos, histórico ou mensagens NOTIFY', async () => {
        assert.deepEqual(await github.sync({ projectId }), { added: 0, updated: 0 })
        assert.equal((await github.list({ projectId })).length, 7)
        assert.equal((await store.snapshot()).activity.filter((a) => a.actor === 'GitHub').length, 7)
        const since = Date.parse(requests[5].searchParams.get('since')!)
        assert.ok(Date.now() - since >= 5 * 60000 && Date.now() - since < 6 * 60000)
        await observer.query('SELECT 1')
        assert.equal(notifications.length, 1)
      })

      await t.test(
        'Atualiza o vínculo existente sem tocar no título, na etapa ou na versão da tarefa',
        async () => {
          responses.set('issues', [{ ...issue, title: 'Alteração no GitHub', state: 'closed' }])
          responses.set('pulls', [{ ...pr, state: 'closed', merged_at: timestamp, head: { ref: 'renamed' } }])
          responses.set('issues/comments', [{ ...message, body: 'Comentário editado' }])
          assert.deepEqual(await github.sync({ projectId }), { added: 0, updated: 3 })
          const rows = await github.list({ projectId })
          assert.equal(rows.find((r) => r.ref === '#84' && r.kind === 'pr')?.state, 'merged')
          assert.equal(rows.find((r) => r.kind === 'issue')?.state, 'closed')
          assert.deepEqual(
            rows.find((r) => r.ref === '#84' && r.kind === 'pr')?.history?.map((h) => h.state),
            ['open', 'merged'],
          )
          assert.deepEqual(
            rows.find((r) => r.kind === 'issue')?.history?.map((h) => h.state),
            ['open', 'closed'],
          )
          assert.equal(rows.find((r) => r.url === message.html_url)?.title, 'Comentário editado')
          const snapshot = await store.snapshot()
          const task = snapshot.tasks.find((t) => t.id === taskId)!
          assert.equal(task.title, 'Corrigir exportação')
          assert.equal(task.version, 1)
          assert.equal(task.status, 'todo')
          assert.equal(snapshot.notes.length, 0)
          assert.equal(snapshot.activity.filter((a) => a.actor === 'GitHub').length, 10)
          await observer.query('SELECT 1')
          assert.equal(notifications.length, 2)
        },
      )

      await t.test('Janela com mais de 3 páginas retoma do último item lido', async () => {
        const horizon = new Date(Date.now() - 3600000).toISOString()
        const page = () =>
          Response.json([{ ...issue, number: 900, updated_at: horizon }], {
            headers: { link: '<https://api.github.com/next>; rel="next"' },
          })
        responses.set('issues', page)
        responses.set('pulls', [])
        responses.set('commits', [])
        responses.set('issues/comments', [])
        responses.set('pulls/comments', [])
        await pool.query(
          `UPDATE nexo_github_sync SET checkpoint=now()-interval '2 hours' WHERE "projectId"=$1`,
          [projectId],
        )
        const before = requests.length
        await github.sync({ projectId })
        const issuePages = requests.slice(before).filter((r) => r.pathname.endsWith('/issues'))
        assert.equal(issuePages.length, 3)
        assert.equal(issuePages[0].searchParams.get('direction'), 'asc')
        const {
          rows: [row],
        } = await pool.query<{ checkpoint: Date }>(
          'SELECT checkpoint FROM nexo_github_sync WHERE "projectId"=$1',
          [projectId],
        )
        assert.ok(Math.abs(row.checkpoint.getTime() - Date.parse(horizon)) < 2000)
      })

      await t.test(
        'Vínculo manual verifica a origem e o retorno, expande SHA e grava uma atividade por evento',
        async () => {
          const previous = requests.length
          const sha = commit('f', 'Outro commit')
          responses.set('commits/fffffff', sha)
          responses.set('issues/55', { ...issue, number: 55 })
          responses.set('pulls/84', pr)
          responses.set('issues/comments/555', message)
          responses.set('pulls/comments/777', review)
          const params = { taskId, url: root + '/commit/fffffff' }
          const row = await github.link(params)
          assert.equal(row.url, root + '/commit/' + sha.sha)
          assert.equal(requests.length, previous + 1)
          assert.deepEqual(await github.link(params), row)
          assert.equal((await github.link({ taskId, url: root + '/issues/55' })).kind, 'issue')
          assert.equal((await github.link({ taskId, url: root + '/pull/84' })).kind, 'pr')
          assert.equal((await github.link({ taskId: other, url: message.html_url })).kind, 'comment')
          assert.equal((await github.link({ taskId, url: review.html_url })).kind, 'comment')
          assert.equal(
            (await store.snapshot()).activity.filter(
              (a) => a.actor === 'Você' && a.action.startsWith('vinculou'),
            ).length,
            5,
          )

          const sent = requests.length
          for (const url of [
            'http://github.com/' + repo + '/issues/55',
            'https://github.com/other/repo/pull/84',
            'https://github.com@localhost/' + repo + '/commit/' + sha.sha,
            root + '/issues/../pull/84',
            root + '/commit/abc',
            root + '/pull/84?trace=1',
          ])
            await assert.rejects(github.link({ taskId, url }), { status: 400 })
          assert.equal(requests.length, sent)
          await assert.rejects(github.link({ taskId, url: root + '/issues/56#issuecomment-555' }), {
            status: 400,
          })
        },
      )

      await t.test(
        'Uma falha na API mantém o checkpoint e o histórico. O bloqueio exclui chamadas simultâneas.',
        async () => {
          const checkpoint = async () => (await pool.query('SELECT checkpoint FROM nexo_github_sync')).rows[0]
          const rows = await github.list({ projectId })
          const cursor = await checkpoint()
          responses.set('issues', [{ ...issue, title: 'Não aplicar' }])
          responses.set('commits', Response.json({}, { status: 403 }))
          await assert.rejects(github.sync({ projectId }), /Acesso negado/)
          assert.deepEqual(await checkpoint(), cursor)
          assert.deepEqual(await github.list({ projectId }), rows)
          await store.withGithubLock(projectId, async () => {
            await assert.rejects(github.sync({ projectId }), { status: 409 })
          })
        },
      )

      await t.test('Verificações do PR aberto chegam ao evento sem virar atividade', async () => {
        const sha = 'd'.repeat(40)
        const now = new Date().toISOString()
        const body = 'Resumo\n\n## Como testar\n- npm test: ok'
        responses.set('issues', [])
        responses.set('commits', [])
        responses.set('issues/comments', [])
        responses.set('pulls/comments', [])
        responses.set('pulls', [{ ...pr, updated_at: now, body, head: { ...pr.head, sha } }])
        responses.set('commits/' + sha + '/check-runs', {
          check_runs: [
            { status: 'completed', conclusion: 'success' },
            { status: 'in_progress', conclusion: null },
          ],
        })
        responses.set('commits/' + sha + '/status', { statuses: [] })
        const event = async () =>
          (await github.list({ projectId })).find((r) => r.kind === 'pr' && r.ref === '#84')
        await github.sync({ projectId })
        assert.equal((await event())?.checks, 'pending')
        assert.equal((await event())?.metadata?.tests, true)
        const feed = async () => (await store.snapshot()).activity.filter((a) => a.actor === 'GitHub').length
        const before = await feed()
        responses.set('commits/' + sha + '/status', { statuses: [{ state: 'failure' }] })
        await github.sync({ projectId })
        assert.equal((await event())?.checks, 'fail')
        assert.equal(await feed(), before)
        // Falha ao ler verificações não derruba a sync nem apaga o último sinal.
        responses.set('commits/' + sha + '/check-runs', Response.json({}, { status: 500 }))
        await github.sync({ projectId })
        assert.equal((await event())?.checks, 'fail')
        assert.equal(rollup([]), null)
        assert.equal(rollup(['success', 'skipped', 'neutral']), 'pass')
      })
    } finally {
      observer.release(true)
    }
  },
)

test(
  'PRs e revisões do GitHub movem a tarefa com as mesmas regras do quadro',
  { skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para o banco local de testes.' },
  async (t) => {
    const namespace = 'nexo_ghm_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    const pool = new Pool({ connectionString, options: '-c search_path=' + namespace })
    const store = new Store(pool)
    const github = new GithubEvents(pool, store)
    t.after(async () => {
      await pool.end()
      await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      await admin.end()
    })
    await store.migrate()
    await github.migrate()
    const { id: projectId } = await store.createProject({ name: 'Fluxo', key: 'ORB', repo })
    const create = async (title: string, steps: string[] = []) => {
      const task = await store.createTask({
        projectId,
        title,
        steps: steps.map((step) => ({ title: step, done: false })),
      })
      return store.updateTask({ taskId: task.id, version: task.version, status: 'doing', actor: 'Ana' })
    }
    const get = async (id: string) => (await store.snapshot()).tasks.find((x) => x.id === id)!
    const notes = async (id: string) =>
      (await store.snapshot()).notes.filter((n) => n.taskId === id && n.author === 'GitHub')
    let clock = Date.now() - 50000
    const deliver = async (kind: string, raw: unknown, delivery: string = randomUUID()) =>
      assert.equal(
        await github.deliver({ projectId, repo: repo.toLowerCase(), delivery, digest: delivery, kind, raw }),
        204,
      )
    const pull = (number: number, title: string, extra: Record<string, unknown> = {}) => {
      const at = new Date((clock += 1000)).toISOString()
      return {
        action: 'opened',
        pull_request: {
          ...common,
          updated_at: at,
          number,
          title,
          state: 'open',
          head: { ref: 'feature/x' },
          ...extra,
        },
      }
    }
    const merged = (number: number, title: string, body: string) => {
      const at = new Date((clock += 1000)).toISOString()
      return pull(number, title, { state: 'closed', body, merged_at: at, closed_at: at })
    }

    await t.test('PR aberto leva doing a review. Rascunho espera ficar pronto.', async () => {
      const task = await create('Abrir PR')
      const key = 'ORB-' + task.number
      await deliver('pull_request', pull(10, key + ' rascunho', { draft: true }))
      assert.equal((await get(task.id)).status, 'doing')
      await deliver('pull_request', pull(10, key + ' rascunho', { draft: false }))
      const moved = await get(task.id)
      assert.equal(moved.status, 'review')
      assert.equal(moved.columnId, 'review')
      assert.ok((await store.snapshot()).activity.some((a) => a.actor === 'GitHub' && a.taskId === task.id))
    })

    await t.test('Alterações solicitadas devolvem a doing. Reenvio não move de novo.', async () => {
      const task = await create('Revisar')
      await deliver('pull_request', pull(11, 'ORB-' + task.number))
      assert.equal((await get(task.id)).status, 'review')
      const review = {
        action: 'submitted',
        review: {
          id: 901,
          user: { login: 'ana' },
          body: 'Ajustar nomes',
          state: 'changes_requested',
          submitted_at: new Date((clock += 1000)).toISOString(),
          html_url: root + '/pull/11#pullrequestreview-901',
        },
        pull_request: pull(11, 'ORB-' + task.number).pull_request,
      }
      await deliver('pull_request_review', review)
      const back = await get(task.id)
      assert.equal(back.status, 'doing')
      // Alguém leva a review de novo. A mesma revisão, noutra entrega, não desfaz isso.
      await store.updateTask({ taskId: task.id, version: back.version, status: 'review', actor: 'Ana' })
      await deliver('pull_request_review', review)
      await deliver('pull_request', pull(11, 'ORB-' + task.number))
      assert.equal((await get(task.id)).status, 'review')
    })

    await t.test('Merge que fecha a chave conclui só com etapas e dependências prontas', async () => {
      const ready = await create('Pronta', ['Testar'])
      await store.updateTask({
        taskId: ready.id,
        version: ready.version,
        stepOps: [{ index: 0, done: true }],
        actor: 'Ana',
      })
      await deliver('pull_request', merged(12, 'Entrega', 'Closes ORB-' + ready.number))
      assert.equal((await get(ready.id)).status, 'done')

      const open = await create('Aberta', ['Testar', 'Documentar'])
      const payload = merged(13, 'Entrega', 'Fecha ORB-' + open.number)
      await deliver('pull_request', payload)
      const kept = await get(open.id)
      assert.equal(kept.status, 'doing')
      const [note] = await notes(open.id)
      assert.equal(note.kind, 'analysis')
      assert.match(note.body, /2 etapas abertas/)
      await deliver('pull_request', payload)
      assert.equal((await notes(open.id)).length, 1)

      // Mencionar a chave sem palavra de fechamento só vincula.
      const plain = await create('Mencionada')
      await deliver('pull_request', merged(14, 'Parte de ORB-' + plain.number, ''))
      assert.equal((await get(plain.id)).status, 'doing')
    })

    await t.test('Tarefa bloqueada ou com intervenção fica parada', async () => {
      const locked = await create('Bloqueada')
      await pool.query('UPDATE nexo_tasks SET locked=true WHERE id=$1', [locked.id])
      await deliver('pull_request', pull(15, 'ORB-' + locked.number))
      const row = await get(locked.id)
      assert.equal(row.status, 'doing')
      assert.equal(row.version, locked.version)
      const paused = await create('Pausada')
      await pool.query("UPDATE nexo_tasks SET intervention='Aguardando' WHERE id=$1", [paused.id])
      await deliver('pull_request', pull(16, 'ORB-' + paused.number))
      assert.equal((await get(paused.id)).status, 'doing')
    })

    await t.test('Tarefa concluída não volta com PR reaberto ou alterações solicitadas', async () => {
      const task = await create('Concluída')
      const done = await store.updateTask({
        taskId: task.id,
        version: task.version,
        status: 'done',
        actor: 'Ana',
      })
      await deliver('pull_request', pull(17, 'ORB-' + task.number))
      assert.equal((await get(task.id)).status, 'done')
      assert.equal((await get(task.id)).version, done.version)
    })
  },
)
