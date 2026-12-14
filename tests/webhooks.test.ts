import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { Store } from '../server/store.js'
import {
  addWebhook,
  deliverDue,
  listWebhooks,
  migrateWebhooks,
  removeWebhook,
  sign,
} from '../server/webhooks.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL

test(
  'Webhooks de saída entram na fila com a atividade, saem assinados e tentam de novo',
  { skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para o banco local de testes.' },
  async (t) => {
    const namespace = 'nexo_hook_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    const pool = new Pool({ connectionString, options: '-c search_path=' + namespace })
    t.after(async () => {
      await pool.end()
      await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      await admin.end()
    })
    const store = new Store(pool)
    await store.migrate()
    await migrateWebhooks(pool)
    const { id: projectId } = await store.createProject({ key: 'HOK', name: 'Ganchos' })
    await assert.rejects(addWebhook(pool, { projectId, url: 'http://inseguro.test/x' }))
    const hook = await addWebhook(pool, { projectId, url: 'https://destino.test/nexo' })
    assert.match(hook.secret, /^whsec_[a-f0-9]{48}$/)
    await assert.rejects(addWebhook(pool, { projectId, url: 'https://destino.test/nexo' }), { status: 409 })

    const sent: { body: string; signature: string | null }[] = []
    let status = 200
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://destino.test/nexo')
      sent.push({ body: String(init.body), signature: new Headers(init.headers).get('x-nexo-signature-256') })
      return new Response(null, { status })
    })

    await store.createTask({ projectId, title: 'Avisar o destino' })
    assert.equal(await deliverDue(pool), 1)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].signature, sign(hook.secret, sent[0].body))
    assert.equal(JSON.parse(sent[0].body).activity.projectId, projectId)
    assert.equal(await deliverDue(pool), 0)

    status = 500
    await store.createTask({ projectId, title: 'Destino fora do ar' })
    assert.equal(await deliverDue(pool), 0)
    const [row] = await listWebhooks(pool, { projectId })
    assert.equal(row.pending, 1)
    const {
      rows: [retry],
    } = await pool.query(
      `SELECT attempts,error,"nextAt" > now() AS later FROM nexo_webhook_deliveries WHERE "deliveredAt" IS NULL`,
    )
    assert.deepEqual(retry, { attempts: 1, error: 'HTTP 500', later: true })

    await removeWebhook(pool, { projectId, id: hook.id })
    assert.deepEqual(await listWebhooks(pool, { projectId }), [])
  },
)
