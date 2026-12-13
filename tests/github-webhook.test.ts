import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { Pool } from 'pg'
import { GithubEvents } from '../server/github-events.js'
import { githubWebhook } from '../server/github-webhook.js'
import { Store } from '../server/store.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL
const repo = 'org/Projeto'
const root = 'https://github.com/' + repo
const repository = { id: 123, full_name: repo.toLowerCase() }
const timestamp = '2026-01-02T10:00:00Z'
const later = '2026-01-02T10:05:00Z'
const common = { user: { login: 'maia' }, created_at: timestamp, updated_at: timestamp }
const issue = { ...common, title: 'ORB-1 Exportação', state: 'open', number: 42 }
const pr = { ...common, title: 'Rever IDs', number: 84, state: 'open', head: { ref: 'feature/orb-02-ids' } }
const message = { ...common, id: 555, body: 'Aprovado', html_url: root + '/issues/42#issuecomment-555' }
const review = { ...common, id: 777, body: 'Corrigir', html_url: root + '/pull/84#discussion_r777' }
function push(prefix: string, body: string, branch = 'main') {
  return {
    ref: 'refs/heads/' + branch,
    commits: [
      { id: prefix.repeat(40), timestamp, message: body, author: { name: 'Maia', username: 'maia' } },
    ],
  }
}

test(
  'Webhook da VPS com HTTP e PostgreSQL descartáveis',
  {
    skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para o banco local de testes.',
  },
  async (t) => {
    const namespace = 'nexo_hook_' + randomUUID().replaceAll('-', '')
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
    const { id: projectId } = await store.createProject({ name: 'Teste', key: 'ORB', repo })
    const { id: first } = await store.createTask({ projectId, title: 'Exportação' })
    const { id: second } = await store.createTask({ projectId, title: 'Rever IDs' })
    const secret = randomBytes(32).toString('hex')
    const target = { projectId, repositoryId: repository.id, repo, secret }
    const db = { pool, store }
    assert.throws(() => githubWebhook(db, [target, target]))
    assert.throws(() => githubWebhook(db, [{ ...target, secret: 'curto' }]))
    let hook = githubWebhook(db, [])
    const http = createServer(async (req, res) => {
      res.writeHead(await hook(req)).end()
    })
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    t.after(() => {
      http.close()
      http.closeAllConnections()
    })
    const address = http.address()
    assert.ok(address && typeof address !== 'string')
    const url = 'http://127.0.0.1:' + address.port + '/github/webhook'
    async function post(
      kind: string,
      data: object = {},
      delivery: string = randomUUID(),
      headers: Record<string, string> = {},
    ) {
      const body = JSON.stringify({ repository, ...data })
      const signature = createHmac('sha256', secret).update(body).digest('hex')
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'x-github-event': kind,
          'x-github-delivery': delivery,
          'x-hub-signature-256': 'sha256=' + signature,
          ...headers,
        },
        body,
      })
      assert.equal(await response.text(), '')
      return response.status
    }
    const events = () => github.list({ projectId })
    const feed = async () => (await store.snapshot()).activity.filter((a) => a.actor === 'GitHub')
    const receipts = async () => (await pool.query('SELECT delivery FROM nexo_github_deliveries')).rowCount
    await t.test(
      'Requer configuração explícita, assinatura válida e mesmo projeto, ID e nome do repositório',
      async () => {
        assert.equal(await post('ping'), 404)
        hook = githubWebhook(db, [{ ...target, projectId: randomUUID() }])
        assert.equal(await post('ping'), 403)
        hook = githubWebhook(db, [target])
        assert.equal(await post('ping'), 204)
        assert.equal(
          await post('ping', {}, undefined, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }),
          401,
        )
        assert.equal(await post('ping', {}, undefined, { 'content-type': 'text/plain' }), 415)
        assert.equal(await post('ping', {}, 'invalido'), 400)
        assert.equal(await post('ping', { repository: { ...repository, id: 987 } }), 401)
        assert.equal(await post('ping', { repository: { ...repository, full_name: 'org/outro' } }), 401)
        assert.equal(await post('ping', { padding: 'a'.repeat(4 * 1024 * 1024) }), 413)
        assert.equal(
          await post('pull_request_review_comment', {
            action: 'created',
            pull_request: issue,
            comment: review,
          }),
          400,
        )
        assert.equal(await post('issues', { action: 'opened' }), 400)
        await pool.query('UPDATE nexo_projects SET locked=true')
        assert.equal(await post('issues', { action: 'opened', issue }), 403)
        await pool.query("UPDATE nexo_projects SET locked=false,repo='org/outro'")
        assert.equal(await post('ping'), 403)
        await pool.query('UPDATE nexo_projects SET repo=$1', [repo])
        assert.equal(await receipts(), 0)
      },
    )
    await t.test('Deduplica concorrência e recupera comentários e commits anteriores ao PR', async () => {
      const id = randomUUID()
      const initial = { action: 'created', pull_request: { number: 84 }, comment: review }
      assert.deepEqual(
        await Promise.all([
          post('pull_request_review_comment', initial, id),
          post('pull_request_review_comment', initial, id),
        ]),
        [204, 204],
      )
      assert.equal(await receipts(), 1)
      assert.equal(await post('push', push('c', 'Duplicado'), id), 409)
      assert.equal(
        await post('pull_request_review_comment', {
          ...initial,
          action: 'edited',
          comment: { ...review, body: 'Corrigido', updated_at: later },
        }),
        204,
      )
      assert.equal(await post('push', push('a', 'Closes #84')), 204)
      assert.deepEqual(await events(), [])
      assert.equal(await post('pull_request', { action: 'opened', pull_request: pr }), 204)
      const rows = await events()
      assert.equal(rows.length, 3)
      assert.ok(rows.every((r) => r.taskId === second))
      assert.equal(rows.find((r) => r.kind === 'comment')?.title, 'Corrigido')
      assert.equal(rows.find((r) => r.kind === 'commit')?.url, root + '/commit/' + 'a'.repeat(40))
      assert.equal((await pool.query('SELECT url FROM nexo_github_pending')).rowCount, 0)
      assert.equal(await post('pull_request_review_comment', initial), 204)
      assert.equal(await post('push', push('a', 'Closes #84')), 204)
      assert.equal((await feed()).length, 3)
    })
    await t.test(
      'Push por branch, issue e comentário mantêm a última edição e o cursor da sincronização',
      async () => {
        assert.equal(await post('push', push('b', 'IDs', 'feature/ORB-01-filtro')), 204)
        assert.equal(await post('issues', { action: 'opened', issue }), 204)
        assert.equal(
          await post('issues', {
            action: 'closed',
            issue: { ...issue, updated_at: later, closed_at: later, state: 'closed' },
          }),
          204,
        )
        assert.equal(
          await post('issues', { action: 'edited', issue: { ...issue, title: 'Versão antiga' } }),
          204,
        )
        assert.equal(await post('issue_comment', { action: 'created', issue, comment: message }), 204)
        assert.equal(await post('issue_comment', { action: 'deleted', issue, comment: message }), 204)
        const rows = (await events()).filter((r) => r.taskId === first)
        assert.equal(rows.length, 3)
        const event = rows.find((r) => r.kind === 'issue')
        assert.equal(event?.state, 'closed')
        assert.equal(event?.title, issue.title)
        assert.deepEqual(
          event?.history?.map((x) => x.state),
          ['open', 'closed'],
        )
        assert.equal(rows.find((r) => r.kind === 'comment')?.title, message.body)
        assert.ok(rows.every((row) => !('remoteUpdatedAt' in row)))
        assert.equal((await feed()).length, 7)
        assert.equal((await pool.query('SELECT checkpoint FROM nexo_github_sync')).rowCount, 0)
        assert.ok((await store.snapshot()).tasks.every((task) => task.version === 1))
      },
    )
    await t.test('Banco indisponível ao gravar atividade reverte a transação e permite reenvio', async () => {
      const before = await receipts()
      const id = randomUUID()
      const data = push('d', 'ORB-1 Reenvio')
      await pool.query(`CREATE FUNCTION fail_activity() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'offline'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_on_write BEFORE INSERT ON nexo_activity FOR EACH ROW EXECUTE FUNCTION fail_activity()`)
      assert.equal(await post('push', data, id), 503)
      assert.equal(await receipts(), before)
      assert.equal((await events()).length, 6)
      await pool.query('DROP TRIGGER fail_on_write ON nexo_activity')
      assert.equal(await post('push', data, id), 204)
      assert.equal(await post('push', data, id), 204)
      assert.equal((await events()).length, 7)
      assert.equal(await receipts(), before! + 1)
      assert.equal((await feed()).length, 8)
    })
    await t.test('Consulta periódica recupera a issue ausente e resolve as referências da VPS', async (t) => {
      const parent = { ...issue, number: 91, updated_at: new Date().toISOString() }
      assert.equal(await post('push', push('e', 'Resolve #91')), 204)
      const previous = process.env.NEXO_DISABLE_GITHUB
      process.env.NEXO_DISABLE_GITHUB = '1'
      t.after(() => {
        if (previous === undefined) delete process.env.NEXO_DISABLE_GITHUB
        else process.env.NEXO_DISABLE_GITHUB = previous
      })
      t.mock.method(globalThis, 'fetch', async (input: string) => {
        const target = new URL(input)
        assert.equal(target.origin, 'https://api.github.com')
        return Response.json(target.pathname.endsWith('/issues') ? [parent] : [])
      })
      assert.deepEqual(await github.sync({ projectId }), { added: 2, updated: 0 })
      assert.deepEqual(await github.sync({ projectId }), { added: 0, updated: 0 })
      assert.equal((await events()).find((row) => row.ref === 'eeeeeee')?.taskId, first)
      assert.equal((await pool.query('SELECT url FROM nexo_github_pending')).rowCount, 0)
    })
  },
)
