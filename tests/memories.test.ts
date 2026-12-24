import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pool } from 'pg'
import { memoryRequest, parseNote } from '../server/memory-import.js'
import { Store } from '../server/store.js'
import type { ImportItem, ImportSource } from '../server/types.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL

test('Nota do Claude vira título, resumo, tipo e slug', () => {
  const text =
    '---\nname: Decisão_de Banco\ndescription: "Onde ficam os\tbancos"\nmetadata:\n  type: feedback\n---\n\nFicam na VPS.\n'
  const note = parseNote('banco.md', text, new Map([['banco.md', 'Bancos na VPS']]))
  assert.deepEqual(note, {
    slug: 'decisao-de-banco',
    title: 'Bancos na VPS',
    summary: 'Onde ficam os bancos',
    kind: 'howto',
    body: 'Ficam na VPS.',
  })
  // Sem cabeçalho nem índice: o nome do arquivo e o primeiro título bastam.
  const bare = parseNote('meu-guia.md', '# Guia de deploy\nPassos', new Map())
  assert.deepEqual(
    [bare.slug, bare.title, bare.summary, bare.kind],
    ['meu-guia', 'Guia de deploy', '', 'context'],
  )
})

test(
  'Memória do projeto',
  { skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para os testes de integração.' },
  async (t) => {
    const namespace = 'nexo_test_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    const pool = new Pool({ connectionString, options: '-c search_path=' + namespace, max: 8 })
    t.after(async () => {
      await pool.end()
      await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      await admin.end()
    })
    const store = new Store(pool)
    await store.migrate()
    const { id: projectId, version } = await store.createProject({ key: 'MEM', name: 'Memória' })
    const other = await store.createProject({ key: 'OUT', name: 'Outro' })
    const task = await store.createTask({ projectId, title: 'Escolher hospedagem' })
    const base = { projectId, slug: 'deploy-vps', title: 'Deploy na VPS', body: 'Usa ÁGUIA e [[backup]].' }

    await t.test('grava, busca sem acento e liga notas nos dois sentidos', async () => {
      const made = await store.writeMemory({
        ...base,
        kind: 'howto',
        summary: 'Passos para publicar',
        taskId: task.id,
        actor: 'Ana',
      })
      assert.deepEqual(made, {
        slug: 'deploy-vps',
        kind: 'howto',
        title: 'Deploy na VPS',
        version: 1,
        similar: [],
      })
      await store.writeMemory({ projectId, slug: 'backup', title: 'Backup', body: 'Diário. 100% testado.' })
      const slugs = async (query?: string) =>
        (await store.searchMemories({ projectId, query })).items.map((m) => m.slug)
      assert.deepEqual(await slugs('aguia'), ['deploy-vps'])
      assert.deepEqual(await slugs('águia inexistente'), ['deploy-vps'])
      assert.deepEqual(await slugs('%'), [])
      assert.deepEqual(await slugs(), ['backup', 'deploy-vps'])
      // Casar no título vale mais do que casar no texto.
      assert.deepEqual(await slugs('backup'), ['backup', 'deploy-vps'])
      assert.match((await store.searchMemories({ projectId, query: 'aguia' })).items[0].snippet!, /ÁGUIA/)
      assert.equal((await store.searchMemories({ projectId, kind: 'howto' })).total, 1)
      const read = await store.readMemory({ projectId, slug: 'deploy-vps' })
      assert.equal(read.taskKey, 'MEM-1')
      assert.deepEqual(read.links, [{ slug: 'backup', title: 'Backup' }])
      assert.deepEqual((await store.readMemory({ projectId, slug: 'backup' })).backlinks, [
        { slug: 'deploy-vps', title: 'Deploy na VPS' },
      ])
    })

    await t.test('atualizar exige a versão lida e preserva a anterior', async () => {
      await assert.rejects(store.writeMemory(base), { status: 409 })
      const race = await Promise.allSettled([
        store.writeMemory({ projectId, slug: base.slug, body: 'Texto A', version: 1, actor: 'Ana' }),
        store.writeMemory({ projectId, slug: base.slug, body: 'Texto B', version: 1, actor: 'Bia' }),
      ])
      assert.deepEqual(race.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
      const now = await store.readMemory({ projectId, slug: base.slug })
      assert.equal(now.version, 2)
      assert.equal(now.title, base.title)
      assert.deepEqual(
        now.versions.map((v) => [v.version, v.author]),
        [[1, 'Ana']],
      )
      const old = await store.readMemory({ projectId, slug: base.slug, revision: 1 })
      assert.deepEqual([old.body, old.revision, old.version], [base.body, 1, 2])
      await assert.rejects(store.readMemory({ projectId, slug: base.slug, revision: 9 }), { status: 404 })
      // Gravar o mesmo conteúdo não cria versão.
      assert.equal(
        (await store.writeMemory({ projectId, slug: base.slug, body: now.body, version: 2 })).version,
        2,
      )
      for (let v = 2; v < 26; v++)
        await store.writeMemory({ projectId, slug: base.slug, body: 'Texto ' + v, version: v })
      assert.equal((await store.readMemory({ projectId, slug: base.slug })).versions.length, 20)
    })

    await t.test('avisa sobre nota parecida e recusa credencial e dados de outro projeto', async () => {
      const near = await store.writeMemory({
        projectId,
        slug: 'publicar-vps',
        title: 'Deploy na VPS nova',
        body: 'Outro texto',
      })
      assert.deepEqual(near.similar, [{ slug: 'deploy-vps', title: 'Deploy na VPS' }])
      const token = 'ghp_' + 'a'.repeat(36)
      await assert.rejects(
        store.writeMemory({ projectId, slug: 'chave', title: 'Chave', body: 'Use ' + token }),
        { status: 400 },
      )
      await assert.rejects(store.writeMemory({ ...base, slug: 'Inválido!' }), { status: 400 })
      await assert.rejects(store.writeMemory({ ...base, slug: 'x', title: 'duas\nlinhas' }), { status: 400 })
      await assert.rejects(store.writeMemory({ projectId, slug: 'vazia', title: 'Vazia' }), { status: 400 })
      await assert.rejects(store.writeMemory({ ...base, projectId: other.id, slug: 'x', taskId: task.id }), {
        status: 404,
      })
      await assert.rejects(store.readMemory({ projectId: other.id, slug: base.slug }), { status: 404 })
      assert.equal((await store.searchMemories({ projectId: other.id })).total, 0)
    })

    await t.test('brief e contexto levam só o índice, com limite', async () => {
      for (let i = 0; i < 20; i++)
        await store.writeMemory({ projectId, slug: 'nota-' + i, title: 'Nota ' + i, body: 'Corpo reservado' })
      const { memories } = await store.brief({ projectId, agent: 'Ana' })
      assert.equal(memories.total, 23)
      assert.equal(memories.items.length, 20)
      assert.deepEqual(memories.items[0], { slug: 'nota-19', kind: 'context', title: 'Nota 19', summary: '' })
      assert.deepEqual((await store.context({ projectId })).memories, memories)
      assert.deepEqual((await store.brief({ projectId: other.id, agent: 'Ana' })).memories, {
        total: 0,
        items: [],
      })
    })

    await t.test('importa as notas locais com prévia, sem sair da pasta', async (t) => {
      const home = mkdtempSync(join(tmpdir(), 'nexo-memoria-'))
      const previous = process.env.HOME
      process.env.HOME = home
      t.after(() => {
        process.env.HOME = previous
        rmSync(home, { recursive: true })
      })
      const source = home.replace(/[^A-Za-z0-9]/g, '-') + '-Dev-outro'
      const folder = join(home, '.claude', 'projects', source, 'memory')
      mkdirSync(folder, { recursive: true })
      const put = (file: string, text: string) => writeFileSync(join(folder, file), text)
      put('MEMORY.md', '- [Título do índice](a.md) — gancho\n')
      put('a.md', '---\nname: nota-a\ndescription: Resumo A\ntype: project\n---\nTexto A')
      put('b.md', '---\nname: nota-b\n---\nsenha: hunter2hunter2')
      put('c.md', '---\nname: nota-c\n---\nsk-' + 'z'.repeat(40))
      writeFileSync(join(home, 'fora.md'), 'Conteúdo de fora')
      symlinkSync(join(home, 'fora.md'), join(folder, 'd.md'))
      await store.updateProject({ projectId: other.id, repo: 'dono/outro' })
      const ask = <T>(op: string, input: object = {}) =>
        memoryRequest(store, op, { projectId: other.id, ...input }) as Promise<T>
      assert.deepEqual(await ask<ImportSource[]>('memory_sources'), [
        { id: source, label: 'Dev-outro', files: 3, suggested: true },
      ])
      const states = async () =>
        (await ask<ImportItem[]>('memory_preview', { source })).map((i) => [i.file, i.state, i.sensitive])
      assert.deepEqual(await states(), [
        ['a.md', 'new', false],
        ['b.md', 'new', true],
        ['c.md', 'blocked', false],
      ])
      const done = await ask<{ created: number; failed: { file: string }[] }>('memory_import', {
        source,
        files: ['a.md', 'c.md', '../../../fora.md'],
        actor: 'Você',
      })
      assert.equal(done.created, 1)
      assert.deepEqual(
        done.failed.map((f) => f.file),
        ['c.md', '../../../fora.md'],
      )
      assert.equal(
        (await store.readMemory({ projectId: other.id, slug: 'nota-a' })).title,
        'Título do índice',
      )
      assert.equal((await states())[0][1], 'same')
      put('a.md', '---\nname: nota-a\n---\nTexto novo')
      assert.equal((await states())[0][1], 'changed')
      await ask('memory_import', { source, files: ['a.md'] })
      assert.equal((await store.readMemory({ projectId: other.id, slug: 'nota-a' })).version, 2)
      await assert.rejects(ask('memory_preview', { source: '../..' }), { status: 400 })
    })

    await t.test('apagar confere a versão; projeto bloqueado recusa escrita', async () => {
      await assert.rejects(store.deleteMemory({ projectId, slug: 'backup', version: 2 }), { status: 409 })
      await store.deleteMemory({ projectId, slug: 'backup', version: 1, actor: 'Ana' })
      await assert.rejects(store.readMemory({ projectId, slug: 'backup' }), { status: 404 })
      await store.updateProject({ projectId, version, locked: true })
      await assert.rejects(store.writeMemory({ ...base, slug: 'nova' }), { status: 409 })
      await assert.rejects(store.deleteMemory({ projectId, slug: 'nota-1', version: 1 }), { status: 409 })
    })
  },
)
