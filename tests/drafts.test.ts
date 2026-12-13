import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pool } from 'pg'
import { profileDirectory } from '../server/admin-permissions.js'
import { desktopIdentity } from '../server/attention.js'
import { draftRequest, submitDraft, type DraftFields, type DraftSource } from '../server/drafts.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL
test(
  'Rascunhos locais de tarefas',
  { skip: !connectionString && 'Requer PostgreSQL de testes.' },
  async (t) => {
    const url = new URL(connectionString!)
    const host = url.searchParams.get('host') ?? url.hostname
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(host) || host.startsWith('/'))
    const schema = 'nexo_draft_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    const home = await mkdtemp(join(tmpdir(), 'nexo-draft-'))
    const original = process.env.NEXO_HOME
    process.env.NEXO_HOME = home
    t.after(async () => {
      if (original === undefined) delete process.env.NEXO_HOME
      else process.env.NEXO_HOME = original
      await rm(home, { recursive: true, force: true })
      try {
        await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
      } finally {
        await admin.end()
      }
    })
    await admin.query('CREATE SCHEMA ' + schema)
    url.searchParams.set('options', '-c search_path=' + schema)
    const { database } = await import('../server/connection.js')
    const connect = () => database({ DATABASE_URL: url.href })
    let db = await connect()
    t.after(async () => {
      if (!db.pool.ending) await db.close()
    })
    const { id: projectId } = await db.store.createProject({ key: 'TES', name: 'Tarefas' })
    const address = { projectId, taskId: null }
    const read = async (data: object = address) =>
      (await draftRequest(db.store, 'draft_read', data)) as DraftSource
    const scope = (await read()).scope
    const first = { ...address, scope, draftId: randomUUID(), revision: randomUUID() }
    const recipient = await desktopIdentity(db.pool, 'Revisora')
    const dependency = await db.store.createTask({ projectId, title: 'Pré-requisito', status: 'done' })
    const fields: DraftFields = {
      title: '',
      description: 'Primeira linha\nSegunda',
      labels: 'Mac, api',
      color: '#48c8bf',
      stage: 'todo',
      priority: 'high',
      agent: '',
      due: '2030-08-21',
      steps: [{ title: 'Definir plano', done: true }],
      draft: 'Validar no Mac',
      handoff: 'Conferir testes',
      deps: [dependency.id],
      request: 'Aprovar revisão',
      interventionMemberId: recipient,
    }
    const path = join(profileDirectory(db.pool)!, 'drafts', projectId, 'new.json')
    assert.ok(path.startsWith(home + '/'))
    const save = (args: object) => draftRequest(db.store, 'draft_save', args)
    const initial = { ...first, fields, version: null, previous: null }
    await t.test(
      'Preserva campos incompletos sem criar tarefas e recusa escopos ou caminhos inválidos.',
      async () => {
        assert.equal((await read()).draft, null)
        await assert.rejects(read({ ...address, projectId: '../outra-pasta' }))
        await assert.rejects(save({ ...initial, scope: randomUUID() }), { status: 409 })
        const result = await save(initial)
        assert.deepEqual(await save(initial), result)
        assert.deepEqual((await read()).draft?.fields, fields)
        assert.equal((await stat(path)).mode & 0o777, 0o600)
        assert.equal((await read({ ...address, projectId: randomUUID() })).draft, null)
        assert.equal((await read({ ...address, taskId: dependency.id })).draft, null)
        await assert.rejects(submitDraft(db.store, 'create_task', { ...first, actor: 'Autora' }))
        assert.equal((await db.store.listTasks({ projectId })).length, 1)
        assert.equal((await read()).draft?.submitting, false)
      },
    )
    const newTask = { ...first, scope, revision: randomUUID() }
    await t.test('Isola perfis, recupera após reinício e recusa alterações concorrentes.', async () => {
      await db.close()
      const other = new URL(url)
      other.searchParams.set('application_name', 'segundo-perfil')
      db = await database({ DATABASE_URL: other.href })
      assert.equal((await read()).draft, null)
      await assert.rejects(save(initial), { status: 409 })
      await db.close()
      db = await connect()
      const previous = await read()
      assert.deepEqual(previous.draft?.fields, fields)
      assert.notEqual(previous.scope, first.scope)
      newTask.scope = previous.scope
      const args = {
        ...newTask,
        fields: { ...fields, title: 'Teste de retomada' },
        previous: first.revision,
        version: null,
      }
      await save(args)
      await assert.rejects(save({ ...args, revision: randomUUID() }), { status: 409 })
      await assert.rejects(save({ ...args, fields }), { status: 409 })
      await assert.rejects(
        draftRequest(db.store, 'draft_discard', { ...newTask, revision: first.revision }),
        { status: 409 },
      )
      assert.equal((await read()).draft?.fields.title, args.fields.title)
    })
    await t.test(
      'Recupera envio interrompido, impede duplicatas e limpa a cópia já confirmada.',
      async () => {
        const interrupted = { ...(await read()).draft!, submitting: true }
        await writeFile(path, JSON.stringify(interrupted))
        assert.equal((await read()).draft?.submitting, false)
        const send = () => submitDraft(db.store, 'create_task', { ...newTask, actor: 'Autora' })
        const firstSend = send()
        await assert.rejects(send(), { status: 409 })
        const task = await firstSend
        assert.equal(task.id, newTask.draftId)
        assert.equal(task.interventionMemberId, recipient)
        assert.deepEqual(task.labels, ['Mac', 'api'])
        assert.deepEqual(task.dependsOn, fields.deps)
        assert.deepEqual(task.steps, [...fields.steps, { title: fields.draft, done: false }])
        assert.equal((await read()).draft, null)
        await assert.rejects(send(), { status: 409 })
        await writeFile(path, JSON.stringify(interrupted))
        assert.equal((await read()).draft, null)
        assert.equal((await db.store.listTasks({ projectId })).length, 2)
      },
    )
    await t.test(
      'Edição usa a versão original, preserva alterações externas e permite descarte.',
      async () => {
        const taskId = newTask.draftId
        const key = { projectId, taskId }
        const edit = { ...key, scope: newTask.scope, revision: randomUUID(), draftId: randomUUID() }
        const { task } = await db.store.getTask({ taskId })
        const data = {
          ...edit,
          fields: { ...fields, title: 'Edição local' },
          version: task.version,
          previous: null,
        }
        await save(data)
        assert.equal((await read()).draft, null)
        const remote = await db.store.updateTask({ taskId, version: task.version, title: 'Edição remota' })
        await assert.rejects(submitDraft(db.store, 'update_task', { ...edit, actor: 'Autora' }), {
          status: 409,
        })
        assert.equal((await read(key)).draft?.fields.title, 'Edição local')
        assert.equal((await db.store.getTask({ taskId })).task.title, 'Edição remota')
        await draftRequest(db.store, 'draft_discard', edit)
        assert.equal((await read(key)).draft, null)
        const again = { ...edit, draftId: randomUUID(), revision: randomUUID() }
        await save({ ...data, ...again, version: remote.version })
        const updated = await submitDraft(db.store, 'update_task', { ...again, actor: 'Autora' })
        assert.equal(updated.title, 'Edição local')
        assert.equal((await read(key)).draft, null)
      },
    )
  },
)
