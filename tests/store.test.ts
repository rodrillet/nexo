import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { on } from 'node:events'
import test from 'node:test'
import { Pool } from 'pg'
import { Store } from '../server/store.js'
import { defaultColumns } from '../server/types.js'
import { schema } from '../server/schema.js'
import { health } from '../server/health.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL
test(
  'Store PostgreSQL',
  { skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para os testes de integração.' },
  async (t) => {
    // The URL must point to a test database. Isolate each run from public and
    // from other runs, even if multiple tests share the PostgreSQL instance.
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
    await Promise.all([store.migrate(), new Store(pool).migrate()])
    await t.test('Busca, filtros, etiquetas e dependências', async () => {
      const { id: projectId } = await store.createProject({ key: 'BSC', name: 'Busca' })
      const a = await store.createTask({
        projectId,
        title: 'Exportar relatório',
        labels: ['dados'],
        dueDate: '2026-01-10',
      })
      const b = await store.createTask({
        projectId,
        title: 'Revisar 100% das notas',
        description: 'Conferir o CSV',
        dependsOn: [a.id],
      })
      await store.addNote({ taskId: a.id, author: 'Ana', body: 'O cliente pediu gráfico de pizza' })
      assert.deepEqual(
        (await store.searchTasks({ query: 'relatório' })).map((r) => r.id),
        [a.id],
      )
      assert.equal((await store.searchTasks({ query: 'pizza', projectId }))[0].match, 'note')
      assert.deepEqual(
        (await store.searchTasks({ query: '100%' })).map((r) => r.id),
        [b.id],
      )
      assert.deepEqual(
        (await store.listTasks({ projectId, labels: ['dados'] })).map((r) => r.id),
        [a.id],
      )
      assert.deepEqual(
        (await store.listTasks({ projectId, dueBefore: '2026-02-01' })).map((r) => r.id),
        [a.id],
      )
      assert.deepEqual(
        (await store.listTasks({ projectId, query: 'csv' })).map((r) => r.id),
        [b.id],
      )
      assert.equal((await store.listTasks({ projectId, limit: 1, offset: 1 }))[0].id, b.id)
      assert.deepEqual(await store.listLabels({ projectId }), [{ name: 'dados', color: null, tasks: 1 }])
      const first = await store.activityPage({ projectId, limit: 1 })
      assert.equal(first.items.length, 1)
      assert.ok(first.next)
      const second = await store.activityPage({ projectId, limit: 1, cursor: first.next })
      assert.notEqual(second.items[0].id, first.items[0].id)
      const links = await store.taskLinks({ taskId: a.id })
      assert.deepEqual(
        links.dependents.map((d) => d.id),
        [b.id],
      )
      assert.deepEqual(
        (await store.taskLinks({ taskId: b.id })).blockers.map((d) => d.id),
        [a.id],
      )
      await pool.query('DELETE FROM nexo_activity WHERE "projectId"=$1', [projectId])
      await pool.query('DELETE FROM nexo_projects WHERE id=$1', [projectId])
    })
    await t.test('Modelos do projeto preenchem a nova tarefa', async () => {
      const project = await store.createProject({ key: 'MOD', name: 'Modelos' })
      const updated = await store.updateProject({
        projectId: project.id,
        version: project.version,
        templates: [
          {
            name: 'Bug',
            title: '',
            description: 'Passos para reproduzir',
            steps: ['Reproduzir', 'Corrigir'],
            labels: ['bug'],
            priority: 'high',
          },
        ],
      })
      assert.equal(updated.templates?.[0].name, 'Bug')
      const task = await store.createTask({
        projectId: project.id,
        title: 'Falha no login',
        template: 'Bug',
      } as never)
      assert.equal(task.description, 'Passos para reproduzir')
      assert.deepEqual(task.steps, [
        { title: 'Reproduzir', done: false },
        { title: 'Corrigir', done: false },
      ])
      assert.deepEqual([task.priority, task.labels], ['high', ['bug']])
      const own = await store.createTask({
        projectId: project.id,
        title: 'Outro',
        template: 'Bug',
        priority: 'low',
      } as never)
      assert.equal(own.priority, 'low')
      await assert.rejects(
        store.createTask({ projectId: project.id, title: 'X', template: 'Nada' } as never),
        { status: 404 },
      )
      await pool.query('DELETE FROM nexo_activity WHERE "projectId"=$1', [project.id])
      await pool.query('DELETE FROM nexo_projects WHERE id=$1', [project.id])
    })
    await t.test('Retenção apaga só atividade e sessões encerradas antigas', async () => {
      const { id: projectId } = await store.createProject({ key: 'RET', name: 'Retenção' })
      const { id: taskId } = await store.createTask({ projectId, title: 'Antiga' })
      await pool.query(`UPDATE nexo_activity SET "createdAt"=now()-interval '400 days' WHERE "taskId"=$1`, [
        taskId,
      ])
      await pool.query(
        `INSERT INTO nexo_sessions ("taskId","processId",agent,client,"startedAt","endedAt")
         VALUES ($1,gen_random_uuid(),'Ana','Codex',now()-interval '401 days',now()-interval '400 days'),
                ($1,gen_random_uuid(),'Ana','Codex',now(),NULL)`,
        [taskId],
      )
      await assert.rejects(store.prune({ days: 7 }), { status: 400 })
      const removed = await store.prune({ days: 365 })
      assert.ok(removed.activity >= 1)
      assert.equal(removed.sessions, 1)
      assert.equal((await store.getTask({ taskId })).totals.sessions, 1)
      await pool.query('DELETE FROM nexo_activity WHERE "projectId"=$1', [projectId])
      await pool.query('DELETE FROM nexo_projects WHERE id=$1', [projectId])
    })
    await t.test('Leitura com agente declarado respeita a restrição do projeto', async () => {
      const { id: projectId } = await store.createProject({
        key: 'RDX',
        name: 'Leitura',
        allowedAgents: ['Ana'],
      })
      await store.createAgent({ projectId, name: 'Ana', provider: 'Codex' })
      await assert.rejects(store.checkRead({ projectId, agent: 'Zé' }, 'codex'), { status: 403 })
      await store.checkRead({ projectId, agent: 'Ana' }, 'codex')
      await store.checkRead({ projectId }, 'codex')
      await pool.query('DELETE FROM nexo_activity WHERE "projectId"=$1', [projectId])
      await pool.query('DELETE FROM nexo_projects WHERE id=$1', [projectId])
    })
    await t.test('Regras do projeto entram no brief, sem duplicar nem passar do limite', async () => {
      const { id: projectId, version } = await store.createProject({ key: 'RGR', name: 'Regras' })
      const other = await store.createProject({ key: 'RGO', name: 'Outro' })
      const first = await store.addRule({ projectId, body: '  Teste falhando vem antes do fix  ' })
      assert.equal(first.body, 'Teste falhando vem antes do fix')
      assert.equal(first.author, 'Você')
      // Dois agentes registrando a mesma correção ficam com uma regra só.
      const [again, second] = await Promise.all([
        store.addRule({ projectId, body: 'teste falhando vem antes do fix', actor: 'Ana' }),
        store.addRule({ projectId, body: 'Release espera o ok do dono', actor: 'Ana' }),
      ])
      assert.equal(again.id, first.id)
      await store.addRule({ projectId: other.id, body: 'Regra de outro projeto' })
      await assert.rejects(store.addRule({ projectId, body: ' ' }), { status: 400 })
      await assert.rejects(store.addRule({ projectId, body: 'duas\nlinhas' }), { status: 400 })
      await assert.rejects(store.addRule({ projectId, body: 'x'.repeat(281) }), { status: 400 })
      const brief = await store.brief({ projectId, agent: 'Ana' })
      assert.deepEqual(brief.rules, [
        { id: first.id, body: first.body },
        { id: second.id, body: second.body },
      ])
      assert.equal(brief.task, null)
      const context = await store.context({ projectId })
      assert.deepEqual(
        context.rules.map((r) => [r.body, r.author]),
        [
          [first.body, 'Você'],
          [second.body, 'Ana'],
        ],
      )
      const board = await store.board(projectId)
      assert.deepEqual(
        board.rules?.map((r) => r.id),
        [first.id, second.id],
      )
      await assert.rejects(store.removeRule({ projectId: other.id, ruleId: first.id }), { status: 404 })
      assert.equal((await store.removeRule({ projectId, ruleId: first.id, actor: 'Ana' })).id, first.id)
      await assert.rejects(store.removeRule({ projectId, ruleId: first.id }), { status: 404 })
      const { rows } = await pool.query<{ actor: string; action: string }>(
        'SELECT actor,action FROM nexo_activity WHERE "projectId"=$1 AND action LIKE \'%regra%\' ORDER BY "createdAt"',
        [projectId],
      )
      assert.deepEqual(
        rows.map((r) => r.actor + ' ' + r.action),
        [
          'Você adicionou a regra: ' + first.body,
          'Ana adicionou a regra: ' + second.body,
          'Ana removeu a regra: ' + first.body,
        ],
      )
      for (let i = 0; i < 29; i++) await store.addRule({ projectId, body: 'Regra ' + i })
      await assert.rejects(store.addRule({ projectId, body: 'Uma a mais' }), { status: 409 })
      await store.updateProject({ projectId, version, locked: true })
      await assert.rejects(store.addRule({ projectId, body: 'Projeto bloqueado' }), { status: 409 })
      await assert.rejects(store.removeRule({ projectId, ruleId: second.id }), { status: 409 })
      await pool.query('DELETE FROM nexo_projects WHERE id = ANY($1)', [[projectId, other.id]])
    })
    await t.test('Migração registra o checksum e só reaplica quando o SQL muda', async () => {
      const applied = async () =>
        (await pool.query(`SELECT checksum,"appliedAt" FROM nexo_schema_migrations WHERE id='001-core'`))
          .rows[0]
      const first = await applied()
      assert.match(first.checksum, /^[a-f0-9]{64}$/)
      await store.migrate()
      assert.deepEqual(await applied(), first)
      await pool.query(`UPDATE nexo_schema_migrations SET checksum='antigo' WHERE id='001-core'`)
      await store.migrate()
      assert.equal((await applied()).checksum, first.checksum)
    })
    assert.deepEqual(await store.snapshot(), {
      projects: [],
      tasks: [],
      notes: [],
      activity: [],
      rules: [],
      agents: [],
      sessions: [],
    })

    assert.deepEqual(await store.board(), {
      projects: [],
      tasks: [],
      notes: [],
      activity: [],
      agents: [],
      rules: [],
      sessions: [],
    })
    await assert.rejects(store.board(randomUUID()), { status: 404 })
    await t.test(
      'Resumo e paginação mantêm presença, contagens, empates e ordem durante novas gravações',
      async (context) => {
        const { id: projectId } = await store.createProject({ key: 'PAG', name: 'Paginação' })
        context.after(async () => {
          await pool.query('DELETE FROM nexo_projects WHERE id=$1', [projectId])
        })
        const { id: taskId } = await store.createTask({ projectId, title: 'Teste de páginas' })
        const args = [taskId]
        await pool.query(
          `INSERT INTO nexo_notes ("taskId",author,kind,body,"createdAt") SELECT $1,'Luz','analysis','Nota '||n,statement_timestamp() FROM generate_series(1,65)n`,
          args,
        )
        await pool.query(
          `INSERT INTO nexo_sessions ("taskId","processId",agent,client,"startedAt","endedAt") SELECT $1,gen_random_uuid(),'Luz','Codex',now(),CASE WHEN n<>1 THEN now() END FROM generate_series(1,65)n`,
          args,
        )
        await pool.query(
          `INSERT INTO nexo_activity ("projectId","taskId",actor,action,"sessionId","createdAt")
        SELECT $2,$1,'Luz','Revisou',id,statement_timestamp() FROM nexo_sessions WHERE "taskId"=$1`,
          [taskId, projectId],
        )
        const summary = await store.boardSummary(projectId)
        assert.equal(summary.sessions?.length, 1)
        assert.ok(summary.sessions?.[0].active)
        assert.deepEqual(summary.notes, [])
        assert.equal(summary.noteCounts?.[taskId], 65)
        assert.deepEqual(summary.tasks, (await store.board(projectId)).tasks)
        const detail = await store.getTask({ taskId })
        assert.equal(detail.notes.length, 30)
        assert.equal(detail.sessions.length, 30)
        assert.equal(detail.activity.length, 30)
        assert.deepEqual(detail.totals, { notes: 65, activity: 66, sessions: 65, usage: null })
        const ctx = await store.context({ projectId, taskId })
        assert.equal(ctx.notes.length, 30)
        assert.equal(ctx.queueTotal, 1)
        for (const tab of ['notes', 'sessions', 'history']) {
          const table =
            tab === 'sessions' ? 'nexo_sessions' : tab === 'notes' ? 'nexo_notes' : 'nexo_activity'
          const date = tab === 'sessions' ? 'startedAt' : 'createdAt'
          const expected = (
            await pool.query(
              `SELECT id FROM ${table} WHERE "taskId"=$1 ORDER BY "${date}" DESC,id DESC`,
              args,
            )
          ).rows.map((r) => r.id)
          let page = await store.detailPage({ taskId, tab })
          assert.ok(page.next)
          if (tab === 'notes') await store.addNote({ taskId, author: 'Luz', body: 'Nova nota' })
          if (tab === 'history') assert.ok(page.sessions.length > 0)
          const ids = page.items.map((r) => r.id)
          while (page.next) {
            page = await store.detailPage({ taskId, tab, cursor: page.next })
            ids.push(...page.items.map((r) => r.id))
            assert.ok(ids.length <= expected.length)
          }
          assert.deepEqual(ids, expected)
        }
        assert.equal((await store.boardSummary(projectId)).noteCounts?.[taskId], 66)
        await assert.rejects(store.detailPage({ taskId, tab: 'notes', limit: 500 }), { status: 400 })
      },
    )
    await t.test('Valida, preserva metadados e notifica somente ao confirmar', async () => {
      await assert.rejects(store.createProject({ name: 'Teste', key: '?' }), { status: 400 })
      const c = await pool.connect()
      try {
        await c.query('LISTEN nexo_change')
        const notifications = on(c, 'notification', { signal: AbortSignal.timeout(3000) })
        const project = await store.createProject({
          name: 'Produto',
          key: 'prod',
          color: '#1030FF',
          repo: 'org/repo',
        })
        for await (const [event] of notifications) {
          if (event.payload === project.id) break
        }
        assert.equal(project.key, 'PROD')
        const updated = await store.updateProject({ projectId: project.id, name: 'Equipe' })
        assert.equal(updated.name, 'Equipe')
        assert.equal(updated.color, project.color)
        assert.equal(updated.repo, project.repo)
        await assert.rejects(store.createProject({ name: 'Outro', key: 'PROD' }), { status: 409 })
        const saved = await store.snapshot()
        assert.deepEqual(saved.projects, [updated])
        assert.equal(saved.activity.length, 2)
      } finally {
        c.release(true)
      }
    })

    await t.test('Movimentos mantêm posições contíguas e não atravessam projetos', async () => {
      const { id: projectId } = await store.createProject({ name: 'Ordem', key: 'OR' })
      const { id: other } = await store.createProject({ name: 'Externo', key: 'EXT' })
      const outside = await store.createTask({ projectId: other, title: 'Externa' })
      const a = await store.createTask({ projectId, title: 'A', labels: ['PDF'], priority: 'high' })
      const b = await store.createTask({ projectId, title: 'B' })
      const c = await store.createTask({ projectId, title: 'C' })
      const d = await store.createTask({ projectId, title: 'D', status: 'review' })
      const listing = async (status = 'todo') =>
        (await store.snapshot()).tasks
          .filter((t) => t.projectId === projectId && t.status === status)
          .map((t) => t.title + t.position)
      await assert.rejects(store.updateTask({ taskId: a.id, version: a.version, beforeId: outside.id }), {
        status: 409,
      })
      assert.deepEqual(await listing(), ['A0', 'B1', 'C2'])
      const changed = await store.updateTask({ taskId: a.id, version: a.version, beforeId: c.id })
      assert.deepEqual(changed.labels, ['PDF'])
      assert.equal(changed.priority, 'high')
      assert.deepEqual(await listing(), ['B0', 'A1', 'C2'])
      await store.updateTask({ taskId: c.id, version: c.version, beforeId: b.id })
      assert.deepEqual(await listing(), ['C0', 'B1', 'A2'])
      await store.updateTask({ taskId: b.id, version: b.version, beforeId: d.id, status: 'review' })
      assert.deepEqual(await listing(), ['C0', 'A1'])
      assert.deepEqual(await listing('review'), ['B0', 'D1'])
      await store.updateTask({ taskId: d.id, version: d.version, beforeId: null, status: 'todo' })
      assert.deepEqual(await listing(), ['C0', 'A1', 'D2'])
      await assert.rejects(store.context({ projectId, taskId: outside.id }), { status: 404 })
    })

    await t.test('Dois agentes não assumem a mesma tarefa. Uma segunda sessão recupera a atual', async () => {
      const { id: projectId } = await store.createProject({ name: 'Agentes', key: 'AG' })
      const reserved = await store.createTask({ projectId, title: 'Reservada', assignee: 'Theo' })
      const a = await store.createTask({ projectId, title: 'Primeira' })
      const b = await store.createTask({ projectId, title: 'Segunda' })
      const claims = await Promise.all(
        ['Ana', 'Ana', 'Bia', 'Bia'].map((agent) => new Store(pool).claimNext({ projectId, agent })),
      )
      assert.equal(claims[0]?.id, claims[1]?.id)
      assert.equal(claims[2]?.id, claims[3]?.id)
      assert.deepEqual(new Set(claims.map((t) => t?.id)), new Set([a.id, b.id]))
      assert.equal(await store.claimNext({ projectId, agent: 'Leo' }), null)
      assert.equal((await store.context({ projectId, agent: 'Theo' })).next?.id, reserved.id)
      // Fila vazia explica o que espera em vez de só devolver null.
      const status = await store.queueStatus({ projectId, agent: 'Leo' })
      assert.deepEqual(
        status.waiting.map((w) => [w.key, w.reason]),
        [['AG-1', 'assigned']],
      )
      // Execução sem sessão viva há mais de 30 minutos aparece como parada.
      await pool.query(`UPDATE nexo_tasks SET "updatedAt"=now()-interval '2 hours' WHERE id=$1`, [a.id])
      await pool.query(`UPDATE nexo_sessions SET "lastSeenAt"=now()-interval '2 hours' WHERE "taskId"=$1`, [
        a.id,
      ])
      const stale = (await store.queueStatus({ projectId, agent: 'Leo' })).stale
      assert.equal(stale.length, 1)
      assert.ok(stale[0].idleMinutes! >= 119)
      const task = claims[0]!
      const edits = await Promise.allSettled(
        ['Versão A', 'Versão B'].map((handoff) =>
          store.updateTask({
            taskId: task.id,
            version: task.version,
            handoff,
            actor: 'Ana',
          }),
        ),
      )
      assert.equal(edits.filter((e) => e.status === 'fulfilled').length, 1)
      assert.equal(edits.find((e) => e.status === 'rejected')?.reason.status, 409)
      const comment = await store.addNote({ taskId: task.id, author: 'Ana', body: 'Verifique os testes' })
      const analysis = await store.addNote({
        taskId: task.id,
        author: 'Ana',
        body: 'Veredito',
        kind: 'analysis',
      })
      const fresh = await new Store(pool).context({ projectId, agent: 'Ana' })
      assert.equal(fresh.current?.id, task.id)
      assert.equal(fresh.current?.version, 3)
      assert.match(fresh.current!.handoff, /^Versão [AB]$/)
      assert.deepEqual(fresh.notes, [comment, analysis])
      assert.equal(fresh.next, null)
      assert.equal(fresh.activity[0].actor, 'Ana')
      const next = await store.updateTask({
        taskId: task.id,
        version: 3,
        handoff: 'Novo passo',
        actor: 'Ana',
      })
      assert.equal(next.version, 4)
      const audit = await store.getTask({ taskId: task.id })
      assert.equal(audit.activity[0].previousHandoff, fresh.current?.handoff)
      assert.equal(audit.task.handoff, 'Novo passo')
    })

    await t.test('Leituras do quadro e MCP respeitam projeto, etapa e agente', async () => {
      const { id: projectId } = await store.createProject({ name: 'Consultas', key: 'QQ' })
      const a = await store.createTask({
        projectId,
        title: 'Revisão',
        status: 'review',
        assignee: 'Bruna',
        dueDate: '2024-02-29',
      })
      const b = await store.createTask({ projectId, title: 'Backlog' })
      const n = await store.addNote({ taskId: a.id, author: 'Bruna', body: 'Checando' })
      const first = await store.board()
      assert.equal(first.projects[0].key, 'PROD')
      assert.equal(first.tasks.length, 0)
      const current = await store.board(projectId)
      assert.deepEqual(current.projects, await store.listProjects())
      assert.deepEqual(current.tasks, [b, a])
      assert.deepEqual(current.notes, [n])
      assert.equal(current.activity.length, 4)
      assert.deepEqual(
        (await store.listTasks({ projectId })).map((t) => t.id),
        [b.id, a.id],
      )
      const [listed] = await store.listTasks({ projectId, status: 'review', assignee: 'Bruna' })
      assert.equal(listed.dueDate, '2024-02-29')
      assert.equal(listed.id, a.id)
      const opened = await store.getTask({ taskId: a.id })
      assert.equal(opened.activity.length, 2)
      assert.deepEqual(opened.notes, [n])
      assert.deepEqual(opened.task, a)
      await assert.rejects(store.getTask({ taskId: randomUUID() }), { status: 404 })
    })

    await t.test('Projeto guarda ícone do app ou emoji e recusa marcação', async () => {
      const created = await store.createProject({ name: 'Com ícone', key: 'ICO', icon: 'Globe' })
      assert.equal(created.icon, 'Globe')
      const emoji = await store.updateProject({ projectId: created.id, icon: '🚀' })
      assert.equal(emoji.icon, '🚀')
      // Outros campos não mexem no ícone; null volta ao padrão.
      assert.equal((await store.updateProject({ projectId: created.id, name: 'Renomeado' })).icon, '🚀')
      assert.equal((await store.updateProject({ projectId: created.id, icon: null })).icon, null)
      for (const bad of ['<b>', 'a"b', '', 'x'.repeat(25)])
        await assert.rejects(store.updateProject({ projectId: created.id, icon: bad }), { status: 400 })
      assert.equal((await store.createProject({ name: 'Sem ícone', key: 'SEM' })).icon, null)
    })

    await t.test('Métricas seguem conclusão, reabertura, prioridade e vencimento', async () => {
      const { id: projectId } = await store.createProject({ name: 'Métricas', key: 'MET' })
      const empty = await store.metrics({ projectId })
      assert.deepEqual(empty.byAssignee, [])
      assert.equal((await store.metrics({ projectId, timeZone: 'Asia/Tokyo' })).total, 0)
      await assert.rejects(store.metrics({ projectId, timeZone: "UTC'; DROP TABLE x;--" }), { status: 400 })
      assert.equal(empty.completionRate, 0)
      assert.equal(empty.averageCycleHours, null)
      const a = await store.createTask({
        projectId,
        title: 'Antiga',
        status: 'doing',
        dueDate: '2020-02-29',
        priority: 'urgent',
      })
      assert.equal(a.dueDate, '2020-02-29')
      await store.createTask({ projectId, title: 'Atual', assignee: 'Ana' })
      const done = await store.updateTask({ taskId: a.id, version: a.version, status: 'done' })
      assert.ok(done.completedAt)
      const metrics = await store.metrics({ projectId })
      assert.equal(metrics.total, 2)
      assert.equal(metrics.completionRate, 50)
      assert.equal(metrics.overdue, 0)
      assert.equal(metrics.byStatus.done, 1)
      assert.equal(metrics.byPriority.urgent, 1)
      assert.equal(metrics.completedLast7Days, 1)
      assert.equal(metrics.daily.length, 14)
      assert.equal(metrics.daily.at(-1)?.completed, 1)
      assert.equal(typeof metrics.averageCycleHours, 'number')
      const reopened = await store.updateTask({ taskId: a.id, version: done.version, status: 'todo' })
      assert.equal(reopened.completedAt, null)
      // Reabrir zera o início: o próximo ciclo não herda semanas paradas.
      assert.equal(reopened.startedAt, null)
      assert.equal(reopened.reopenCount, 1)
      const after = await store.metrics({ projectId, days: 30 })
      assert.equal(after.overdue, 1)
      assert.equal(after.reopened, 1)
      assert.equal(after.days, 30)
      assert.equal(after.daily.length, 30)
      assert.equal(after.byColumn.todo, 2)
      await assert.rejects(store.metrics({ projectId, days: 3 }), { status: 400 })
      await assert.rejects(store.metrics({ projectId, timeZone: 'America/Not_A_Zone' }), { status: 400 })

      // Entrega credita quem era responsável ao concluir, não quem assumiu depois.
      const b = await store.createTask({ projectId, title: 'Entrega', assignee: 'Vega', status: 'doing' })
      const shipped = await store.updateTask({ taskId: b.id, version: b.version, status: 'done' })
      assert.equal(shipped.completedBy, 'Vega')
      await store.updateTask({ taskId: b.id, version: shipped.version, assignee: 'Ana' })
      const credit = await store.metrics({ projectId })
      assert.deepEqual(
        credit.byAssignee.find((x) => x.assignee === 'Vega'),
        { assignee: 'Vega', total: 1, done: 1 },
      )
      assert.equal(credit.cycleSample, 1)
      assert.equal(typeof credit.medianCycleHours, 'number')
      assert.equal(typeof credit.averageLeadHours, 'number')

      // Mudanças de fase ficam registradas como dado.
      const { activity } = await store.board(projectId)
      const moves = activity
        .filter((x) => x.taskId === a.id && x.toStatus)
        .map((x) => [x.fromStatus, x.toStatus])
      assert.deepEqual(moves.reverse(), [
        [null, 'doing'],
        ['doing', 'done'],
        ['done', 'todo'],
      ])
    })

    await t.test(
      'Migração de um quadro legado mantém autoria, datas e versão sem inventar sessões',
      async () => {
        const legacyName = 'nexo_v1_' + randomUUID().replaceAll('-', '')
        await admin.query('CREATE SCHEMA ' + legacyName)
        const legacy = new Pool({ connectionString, options: '-c search_path=' + legacyName })
        try {
          await legacy.query(schema.split('CREATE TABLE IF NOT EXISTS nexo_agents')[0])
          const {
            rows: [{ projectId, taskId }],
          } = await legacy.query(`
          WITH p AS (INSERT INTO nexo_projects (name,key,description,color) VALUES ('Legado','LEG','','#abcdef') RETURNING id),
          t AS (INSERT INTO nexo_tasks ("projectId",number,title,description,status,priority,labels,position,assignee,version,handoff,"startedAt")
            SELECT id,1,'Legada','','doing','high','{}',0,'Claude',4,'Falta revisar',now() FROM p RETURNING id,"projectId")
          INSERT INTO nexo_activity ("projectId","taskId",actor,action)
          SELECT "projectId",id,'Ana','criou LEG-1' FROM t RETURNING "projectId","taskId"`)
          const upgraded = new Store(legacy)
          await Promise.all([upgraded.migrate(), upgraded.migrate()])
          const board = await upgraded.board(projectId)
          assert.equal(board.tasks[0].id, taskId)
          assert.equal(board.tasks[0].createdBy, 'Ana')
          assert.ok(board.tasks[0].startedAt)
          assert.equal(board.tasks[0].version, 4)
          assert.equal(board.tasks[0].handoff, 'Falta revisar')
          assert.deepEqual(board.tasks[0].steps, [])
          assert.equal(board.tasks[0].color, null)
          assert.equal(board.tasks[0].createdSessionId, null)
          assert.equal(board.tasks[0].startedSessionId, null)
          assert.equal(board.agents?.[0].provider, 'Claude')
          assert.deepEqual(board.sessions, [])
        } finally {
          await legacy.end()
          await admin.query('DROP SCHEMA ' + legacyName + ' CASCADE')
        }
      },
    )

    await t.test('Nomes por projeto, cor e checklist persistem e respeitam a versão', async () => {
      const { id: projectId } = await store.createProject({ key: 'ORQ', name: 'Orquestrador' })
      const { id: other } = await store.createProject({ key: 'OR2', name: 'Outro quadro' })
      const agent = await store.createAgent({ projectId, name: 'Pixel', provider: 'Claude' })
      assert.deepEqual(await store.createAgent({ projectId, name: 'Pixel', provider: 'Claude' }), agent)
      await assert.rejects(store.createAgent({ projectId, name: 'Pixel', provider: 'Codex' }), {
        status: 409,
      })
      await assert.rejects(store.createAgent({ projectId, name: 'Pixel', provider: 'Inválido' }), {
        status: 400,
      })
      const second = await store.createAgent({ projectId: other, name: 'Pixel', provider: 'Grokbot' })
      assert.notEqual(agent.id, second.id)
      const grok = await store.createAgent({ projectId: other, name: 'Vega', provider: 'Grok' })
      assert.equal(grok.provider, 'Grok')
      const steps = [
        { title: 'Revisar a tela', done: false },
        { title: 'Testar', done: false },
      ]
      const original = await store.createTask({
        projectId,
        title: 'Início',
        assignee: 'Pixel',
        steps,
        color: '#aacc00',
      })
      await assert.rejects(store.createTask({ projectId, title: 'Cor', color: 'red' }), { status: 400 })
      await assert.rejects(
        store.createTask({ projectId, title: 'Item', steps: [{ title: ' ', done: false }] }),
        { status: 400 },
      )
      steps[0].done = true
      const patch = { taskId: original.id, version: original.version, steps }
      const changed = await store.updateTask(patch)
      await assert.rejects(store.updateTask({ ...patch, steps: [] }), { status: 409 })
      assert.deepEqual(changed.steps, steps)
      assert.equal(changed.color, original.color)
      assert.deepEqual((await store.board(projectId)).agents, [agent])
      assert.deepEqual(await store.listAgents({ projectId: other }), [second, grok])
      const metrics = await store.metrics({ projectId })
      assert.equal(metrics.totalSteps, 2)
      assert.equal(metrics.doneSteps, 1)
      assert.equal(metrics.agents, 1)
      assert.equal(metrics.activeSessions, 0)
      const cleared = await store.updateTask({
        taskId: original.id,
        version: changed.version,
        steps: [],
        color: null,
      })
      assert.equal(cleared.color, null)
      assert.deepEqual(cleared.steps, [])
    })

    await t.test('Saúde distingue backup ausente, atrasado e falha de leitura', async () => {
      assert.equal((await health({ pool })).backup, null)
      await pool.query(`CREATE TABLE nexo_backup_health(singleton boolean PRIMARY KEY,checked_at timestamptz NOT NULL,
        valid_at timestamptz,bytes bigint,last_attempt_ok boolean NOT NULL)`)
      await pool.query(`INSERT INTO nexo_backup_health VALUES(true,now(),now()-interval '2 days',10,true)`)
      const late = await health({ pool })
      assert.equal(late.backup?.stale, true)
      assert.deepEqual(late.errors, [])
      await pool.query(`UPDATE nexo_backup_health SET valid_at=now()`)
      assert.equal((await health({ pool })).backup?.stale, false)
      await pool.query('DROP TABLE nexo_backup_health')
    })

    await t.test('Métricas medem revisão, bloqueio e criação por dia', async () => {
      const { id: projectId } = await store.createProject({ key: 'REV', name: 'Revisão' })
      const a = await store.createTask({ projectId, title: 'Base', status: 'review' })
      await store.createTask({ projectId, title: 'Depende', dependsOn: [a.id] })
      await pool.query(`UPDATE nexo_activity SET "createdAt"=now()-interval '3 hours' WHERE "taskId"=$1`, [
        a.id,
      ])
      await store.updateTask({ taskId: a.id, version: a.version, status: 'done' })
      const m = await store.metrics({ projectId })
      assert.ok(m.averageReviewHours! >= 2.9 && m.averageReviewHours! < 3.1)
      assert.equal(m.blocked, 0)
      assert.equal(m.daily.at(-1)?.created, 2)
      const c = await store.createTask({ projectId, title: 'Aberta' })
      await store.createTask({ projectId, title: 'Espera', dependsOn: [c.id] })
      assert.equal((await store.metrics({ projectId })).blocked, 1)
    })

    await t.test('Assumir conta tempo, liberar pausa e sessões viram horas por agente', async () => {
      const { id: projectId } = await store.createProject({ key: 'HRS', name: 'Horas' })
      const task = await store.createTask({ projectId, title: 'Medir' })
      const client = { processId: randomUUID(), client: 'Claude Code', externalId: null }
      const claimed = await store.asClient(client, () => store.claimNext({ projectId, agent: 'Lia' }))
      assert.equal(claimed?.id, task.id)
      assert.ok(claimed && 'timerStartedAt' in claimed && claimed.timerStartedAt)
      await pool.query(`UPDATE nexo_sessions SET "startedAt"=now()-interval '2 hours' WHERE "taskId"=$1`, [
        task.id,
      ])
      await store.asClient(client, () => store.releaseSession({ taskId: task.id }))
      const paused = (await store.getTask({ taskId: task.id })).task
      assert.equal(paused.timerStartedAt, null)
      assert.equal(paused.version, claimed!.version)
      const m = await store.metrics({ projectId })
      assert.equal(m.agentHours[0].agent, 'Lia')
      assert.ok(m.agentHours[0].hours >= 1.9)
      assert.deepEqual(m.transfers, { handoffs: 0, returns: 0, acceptHours: null })
    })

    await t.test('Urgente fura a ordem manual da fila', async () => {
      const { id: projectId } = await store.createProject({ key: 'URG', name: 'Urgência' })
      await store.createTask({ projectId, title: 'Primeira na fila' })
      const urgent = await store.createTask({ projectId, title: 'Incidente', priority: 'urgent' })
      assert.equal((await store.claimNext({ projectId, agent: 'Ana' }))?.id, urgent.id)
    })

    await t.test('Concluir exige etapas verificadas e stepOps marca etapa isolada', async () => {
      const { id: projectId } = await store.createProject({ key: 'CHK', name: 'Checklist' })
      const steps = [
        { title: 'Implementar', done: false },
        { title: 'Testar', done: false },
      ]
      await assert.rejects(store.createTask({ projectId, title: 'Direto', status: 'done', steps }), {
        status: 409,
      })
      const task = await store.createTask({ projectId, title: 'Fluxo', steps })
      const one = await store.updateTask({
        taskId: task.id,
        version: task.version,
        stepOps: [{ index: 0, done: true }],
      })
      assert.deepEqual(
        one.steps.map((s) => s.done),
        [true, false],
      )
      await assert.rejects(
        store.updateTask({ taskId: task.id, version: one.version, stepOps: [{ index: 5, done: true }] }),
        {
          status: 400,
        },
      )
      await assert.rejects(
        store.updateTask({
          taskId: task.id,
          version: one.version,
          steps,
          stepOps: [{ index: 0, done: true }],
        }),
        { status: 400 },
      )
      await assert.rejects(store.updateTask({ taskId: task.id, version: one.version, status: 'done' }), {
        status: 409,
        message: /1 etapa aberta/,
      })
      const done = await store.updateTask({
        taskId: task.id,
        version: one.version,
        status: 'done',
        stepOps: [{ index: 1, done: true }],
      })
      assert.equal(done.status, 'done')
      // Tarefa concluída segue editável, inclusive o checklist.
      const reopened = await store.updateTask({
        taskId: done.id,
        version: done.version,
        stepOps: [{ index: 1, done: false }],
      })
      assert.equal(reopened.steps[1].done, false)
      assert.equal((await store.metrics({ projectId })).doneWithOpenSteps, 1)
      const forced = await store.createTask({
        projectId,
        title: 'Verificada',
        status: 'done',
        steps,
        completeSteps: true,
      })
      assert.ok(forced.steps.every((s) => s.done))
    })

    await t.test(
      'Duas conexões MCP do mesmo agente exigem transferência explícita e encerram sem interferir entre si',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'SES', name: 'Sessões' })
        const orchestrator = { processId: randomUUID(), client: 'Codex CLI', externalId: 'thread-123' }
        const clients = [
          { processId: randomUUID(), client: 'Claude Code', externalId: null },
          { processId: randomUUID(), client: 'Claude Code', externalId: 'thread-456' },
        ]
        const agent = 'Lia'
        await store.createAgent({ projectId, name: agent, provider: 'Claude' })
        const task = await store.asClient(orchestrator, () =>
          store.createTask({ projectId, title: 'Concorrência', assignee: agent, actor: 'Orquestrador' }),
        )
        const taskId = task.id
        assert.ok(task.createdSessionId)
        assert.equal(task.startedSessionId, null)
        assert.equal(task.createdBy, 'Orquestrador')
        assert.equal((await store.listSessions({ projectId, taskId }))[0].active, false)
        const results = await Promise.allSettled(
          clients.map((client) => store.asClient(client, () => store.claimNext({ projectId, agent }))),
        )
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
        assert.equal(results.find((r) => r.status === 'rejected')?.reason.status, 409)
        const old = results[0].status === 'fulfilled' ? 0 : 1
        const first = (await store.listSessions({ projectId, taskId })).find((s) => s.active)!
        assert.equal(first.processId, clients[old].processId)
        const nextClient = clients[1 - old]
        const resumed = await store.asClient(nextClient, () =>
          store.claimNext({ projectId, agent, replaceSessionId: first.id }),
        )
        assert.equal(resumed?.startedSessionId, first.id)
        assert.ok(resumed?.startedAt)
        await assert.rejects(
          store.asClient(clients[old], () =>
            store.claimNext({ projectId, agent, replaceSessionId: first.id }),
          ),
          { status: 409 },
        )
        await assert.rejects(
          store.asClient(clients[old], () =>
            store.updateTask({ taskId, version: resumed!.version, status: 'done' }),
          ),
          { status: 409 },
        )
        await assert.rejects(
          store.asClient(clients[old], () => store.releaseSession({ taskId })),
          { status: 409 },
        )
        await store.endSessions(clients[old].processId)
        await store.heartbeat(clients[old].processId)
        const board = await store.board(projectId)
        assert.equal(board.tasks[0].version, resumed?.version)
        assert.equal(
          board.sessions?.find((s) => s.id === task.createdSessionId)?.externalId,
          orchestrator.externalId,
        )
        assert.ok(board.sessions?.find((s) => s.id === first.id)?.endedAt)
        assert.equal(board.sessions?.filter((s) => s.active).length, 1)
        const second = board.sessions!.find((s) => s.active)!
        assert.equal(second.processId, nextClient.processId)
        assert.equal((await store.metrics({ projectId })).activeSessions, 1)
        const context = await store.context({ projectId, agent })
        assert.equal(context.sessions[0].id, second.id)
        assert.equal(context.activity[0].sessionId, second.id)
        await store.asClient(nextClient, () => store.releaseSession({ taskId }))
        assert.equal((await store.metrics({ projectId })).activeSessions, 0)
        assert.equal((await store.getTask({ taskId })).task.startedSessionId, first.id)
      },
    )

    await t.test(
      'Heartbeat renova somente sessões vivas. A expiração libera a execução preservando o início',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'HBT', name: 'Heartbeat' })
        const identity = { processId: randomUUID(), client: 'Codex', externalId: null }
        const task = await store.asClient(identity, () =>
          store.createTask({ projectId, title: 'Executando', status: 'doing' }),
        )
        const taskId = task.id
        assert.equal(task.assignee, 'Codex')
        assert.equal(task.createdSessionId, task.startedSessionId)
        const runs = () => store.listSessions({ projectId, taskId })
        assert.equal((await runs())[0].active, true)
        await pool.query(`UPDATE nexo_sessions SET "lastSeenAt"=now()-interval '60 seconds' WHERE id=$1`, [
          task.startedSessionId,
        ])
        const before = (await runs())[0]
        await store.heartbeat(identity.processId)
        assert.ok(Date.parse((await runs())[0].lastSeenAt) > Date.parse(before.lastSeenAt))
        await pool.query(`UPDATE nexo_sessions SET "lastSeenAt"=now()-interval '76 seconds' WHERE id=$1`, [
          task.startedSessionId,
        ])
        await store.heartbeat(identity.processId)
        assert.equal((await runs())[0].active, false)
        const replacement = { ...identity, processId: randomUUID() }
        const resumed = await store.asClient(replacement, () =>
          store.claimNext({ projectId, agent: 'Codex' }),
        )
        assert.equal(resumed?.startedSessionId, task.startedSessionId)
        assert.equal((await runs())[0].processId, replacement.processId)
        await store.asClient(replacement, () =>
          store.updateTask({ taskId, version: resumed!.version, status: 'done' }),
        )
        assert.ok((await runs()).every((s) => !s.active && s.endedAt))
      },
    )

    await t.test(
      'Lixeira restaura posições, comentários e IDs sem reutilizar números após exclusão',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'LIX', name: 'Lixeira' })
        const a = await store.createTask({ projectId, title: 'A' })
        const b = await store.createTask({ projectId, title: 'B' })
        const c = await store.createTask({ projectId, title: 'C' })
        const note = await store.addNote({ taskId: b.id, author: 'Ana', body: 'Revisado' })
        const hidden = { taskId: b.id, version: b.version }
        await assert.rejects(store.manageTask('purge', { ...hidden, confirm: true }), { status: 409 })
        const race = await Promise.allSettled([
          store.manageTask('trash', hidden),
          new Store(pool).manageTask('trash', hidden),
        ])
        assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
        const removed = (await store.listTrash({ projectId })).tasks[0]
        assert.ok(removed.deletedAt)
        assert.equal(removed.id, b.id)
        assert.equal((await store.metrics({ projectId })).total, 2)
        assert.deepEqual(
          (await store.board(projectId)).tasks.map((t) => [t.id, t.position]),
          [
            [a.id, 0],
            [c.id, 1],
          ],
        )
        await assert.rejects(store.addNote({ taskId: b.id, author: 'Ana', body: 'Erro' }), { status: 404 })
        await assert.rejects(store.getTask({ taskId: b.id }), { status: 404 })
        await store.manageTask('restore', { taskId: b.id, version: removed.version })
        assert.deepEqual((await store.getTask({ taskId: b.id })).notes, [note])
        assert.deepEqual(
          (await store.board(projectId)).tasks.map((t) => t.id),
          [a.id, b.id, c.id],
        )
        await store.manageTask('trash', { taskId: c.id, version: c.version })
        await assert.rejects(store.manageTask('purge', { taskId: c.id, version: 2 }), { status: 400 })
        await store.manageTask('purge', { taskId: c.id, version: 2, confirm: true })
        const d = await store.createTask({ projectId, title: 'D' })
        assert.equal(d.number, c.number + 1)
        await store.manageProject('trash', { projectId, version: 1 })
        assert.ok(!(await store.listProjects()).some((p) => p.id === projectId))
        assert.deepEqual(await store.listTasks({ projectId }), [])
        assert.equal((await store.listTrash({ projectId })).projects[0].version, 2)
        await assert.rejects(store.createTask({ projectId, title: 'Não permitido' }), { status: 409 })
        await assert.rejects(store.context({ projectId }), { status: 404 })
        await assert.rejects(store.metrics({ projectId }), { status: 404 })
        await store.manageProject('restore', { projectId, version: 2 })
        assert.deepEqual(
          (await store.board(projectId)).tasks.map((t) => t.id),
          [a.id, b.id, d.id],
        )
        await store.manageProject('trash', { projectId, version: 3 })
        await assert.rejects(store.manageProject('purge', { projectId, version: 4 }), { status: 400 })
        await store.manageProject('purge', { projectId, version: 4, confirm: true })
        assert.deepEqual(await store.listTrash({ projectId }), { tasks: [], projects: [] })
        assert.equal((await pool.query('SELECT id FROM nexo_notes WHERE id=$1', [note.id])).rowCount, 0)
      },
    )

    await t.test(
      'Colunas personalizadas ordenam a fila, mantêm fases e realocam cartões ao remover',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'COL', name: 'Colunas' })
        const extra = { id: 'triagem', name: 'Triagem', status: 'todo' as const, color: '#ba45ac' }
        const columns = [extra, ...defaultColumns]
        const v2 = await store.updateProject({
          projectId,
          columns,
          version: 1,
          labelColors: { Produto: '#987654' },
        })
        assert.equal(v2.labelColors.Produto, '#987654')
        await assert.rejects(store.updateProject({ projectId, columns, version: 1 }), { status: 409 })
        await assert.rejects(store.updateProject({ projectId, columns: [...columns, extra], version: 2 }), {
          status: 400,
        })
        const a = await store.createTask({ projectId, title: 'Normal' })
        const b = await store.createTask({ projectId, title: 'Primeira', columnId: extra.id })
        const c = await store.createTask({ projectId, title: 'Depois', columnId: extra.id })
        assert.equal(a.position, 0)
        assert.equal(b.position, 0)
        assert.equal(c.position, 1)
        await assert.rejects(store.updateTask({ taskId: b.id, version: 1, beforeId: a.id }), { status: 409 })
        assert.deepEqual(
          (await store.listTasks({ projectId })).map((t) => t.id),
          [b.id, c.id, a.id],
        )
        assert.equal((await store.context({ projectId })).next?.id, b.id)
        const claimed = await store.claimNext({ projectId, agent: 'Lu' })
        assert.equal(claimed?.id, b.id)
        assert.equal(claimed?.columnId, 'doing')
        assert.equal(claimed?.lastAgent, 'Lu')
        await store.updateProject({ projectId, version: 2, columns: defaultColumns })
        assert.deepEqual(
          (await store.listTasks({ projectId, status: 'todo' })).map((t) => [t.id, t.columnId, t.position]),
          [
            [a.id, 'todo', 0],
            [c.id, 'todo', 1],
          ],
        )
        await assert.rejects(store.updateTask({ taskId: c.id, version: 1, title: 'Antiga' }), { status: 409 })
      },
    )

    await t.test(
      'Dependências impedem ciclos concorrentes, referências externas e avanço prematuro',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'DAG', name: 'Dependências' })
        const { id: other } = await store.createProject({ key: 'DAG2', name: 'Outro' })
        const a = await store.createTask({ projectId, title: 'A' })
        const b = await store.createTask({ projectId, title: 'B' })
        await assert.rejects(store.createTask({ projectId: other, title: 'Fora', dependsOn: [a.id] }), {
          status: 400,
        })
        const cycle = await Promise.allSettled([
          store.updateTask({ taskId: a.id, version: 1, dependsOn: [b.id] }),
          store.updateTask({ taskId: b.id, version: 1, dependsOn: [a.id] }),
        ])
        assert.equal(cycle.filter((r) => r.status === 'fulfilled').length, 1)
        const [parent, child] = cycle[0].status === 'rejected' ? [a, b] : [b, a]
        await assert.rejects(store.updateTask({ taskId: child.id, version: 2, status: 'doing' }), {
          status: 409,
        })
        await assert.rejects(store.manageTask('trash', { taskId: parent.id, version: 1 }), { status: 409 })
        await assert.rejects(store.changeTimer('start', { taskId: child.id, version: 2 }), { status: 409 })
        assert.equal((await store.context({ projectId })).next?.id, parent.id)
        assert.equal((await store.claimNext({ projectId, agent: 'Ana' }))?.id, parent.id)
        assert.equal(await store.claimNext({ projectId, agent: 'Bia' }), null)
        await store.updateTask({ taskId: parent.id, version: 2, status: 'done' })
        assert.equal((await store.claimNext({ projectId, agent: 'Bia' }))?.id, child.id)
        await assert.rejects(store.updateTask({ taskId: parent.id, version: 3, status: 'todo' }), {
          status: 409,
        })
      },
    )

    await t.test(
      'Cronômetro, intervenção e bloqueios interrompem execuções e preservam o tempo total',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'TMP', name: 'Tempo' })
        const { id: taskId } = await store.createTask({ projectId, title: 'Executar' })
        const session = { client: 'Codex', processId: randomUUID(), externalId: null }
        await store.asClient(session, () => store.claimNext({ projectId, agent: 'Téo' }))
        const timers = await Promise.allSettled([
          store.changeTimer('start', { taskId, version: 2 }),
          store.changeTimer('start', { taskId, version: 2 }),
        ])
        // claim_next já iniciou o cronômetro: repetir start não muda a versão.
        assert.equal(timers.filter((r) => r.status === 'fulfilled').length, 2)
        await pool.query(`UPDATE nexo_tasks SET "timerStartedAt"=now()-interval '32 seconds' WHERE id=$1`, [
          taskId,
        ])
        const held = await store.asClient(session, () =>
          store.updateTask({ taskId, version: 2, intervention: 'Revisar requisitos' }),
        )
        assert.ok(held.elapsedSeconds >= 32)
        assert.equal(held.timerStartedAt, null)
        assert.deepEqual(
          (await store.listTasks({ projectId, needsIntervention: true })).map((t) => t.intervention),
          ['Revisar requisitos'],
        )
        assert.equal((await store.listSessions({ projectId, taskId }))[0].active, false)
        assert.equal(await store.claimNext({ projectId, agent: 'Téo' }), null)
        await store.updateTask({ taskId, version: 3, intervention: null })
        await store.changeTimer('start', { taskId, version: 4 })
        const stopped = await store.changeTimer('stop', { taskId, version: 5 })
        assert.ok(stopped.elapsedSeconds >= held.elapsedSeconds)
        const blocked = await store.updateTask({ taskId, version: 6, locked: true })
        assert.equal(blocked.locked, true)
        await assert.rejects(store.updateTask({ taskId, version: 7, status: 'done' }), { status: 409 })
        await assert.rejects(store.addNote({ taskId, author: 'Eu', body: 'Anotação' }), { status: 409 })
        await assert.rejects(store.manageProject('trash', { projectId, version: 1 }), { status: 409 })
        await assert.rejects(
          store.asClient(session, () => store.updateTask({ taskId, version: 7, locked: false })),
          { status: 403 },
        )
        await store.updateTask({ taskId, version: 7, locked: false })
        await store.updateProject({ projectId, version: 1, locked: true })
        await assert.rejects(store.updateTask({ taskId, version: 8, status: 'done' }), { status: 409 })
        await assert.rejects(store.claimNext({ projectId, agent: 'Téo' }), { status: 409 })
        await assert.rejects(
          store.withGithubLock(projectId, async () => true),
          { status: 409 },
        )
        await store.updateProject({ projectId, version: 2, locked: false })
        assert.equal((await store.updateTask({ taskId, version: 8, status: 'done' })).status, 'done')
      },
    )

    await t.test(
      'Política cruza nomes e provedores, proíbe autoelevação e confia na identidade remota autenticada',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'POL', name: 'Política' })
        await store.createAgent({ projectId, name: 'Eva', provider: 'Claude' })
        await store.createAgent({ projectId, name: 'Noa', provider: 'Codex' })
        await store.updateProject({
          projectId,
          version: 1,
          allowedAgents: ['Eva'],
          allowedProviders: ['Claude'],
        })
        const client = { processId: randomUUID(), client: 'Codex', externalId: null }
        await assert.rejects(store.createTask({ projectId, title: 'Fora', assignee: 'Noa' }), { status: 403 })
        await assert.rejects(
          store.asClient(client, () => store.createTask({ projectId, title: 'Fora', actor: 'Eva' })),
          { status: 403 },
        )
        await assert.rejects(
          store.asClient({ ...client, client: 'Claude' }, () =>
            store.createTask({ projectId, title: 'Fora', actor: 'Noa' }),
          ),
          { status: 403 },
        )
        await assert.rejects(
          store.asClient(client, () => store.updateProject({ projectId, version: 2, allowedAgents: [] })),
          { status: 403 },
        )
        const task = await store.createTask({ projectId, title: 'Teste', assignee: 'Eva' })
        const remote = { ...client, authenticated: true, actor: 'Eva' }
        assert.equal(
          (await store.asClient(remote, () => store.claimNext({ projectId, agent: 'Eva' })))?.id,
          task.id,
        )
        await assert.rejects(
          store.asClient(client, () => store.addNote({ taskId: task.id, author: 'Eva', body: 'Indevido' })),
          { status: 403 },
        )
        const note = await store.asClient(remote, () =>
          store.addNote({ taskId: task.id, author: 'Eva', body: 'Validado' }),
        )
        assert.equal(note.author, 'Eva')
        await store.updateProject({ projectId, version: 2, allowedAgents: [], allowedProviders: [] })
        assert.equal((await store.listSessions({ projectId }))[0].active, false)
        assert.ok((await store.createTask({ projectId, title: 'Aberto', assignee: 'Noa' })).id)
      },
    )

    await t.test(
      'O convite limita a edição ao próprio agente mesmo em projeto sem filtros de acesso',
      async () => {
        const { id: projectId } = await store.createProject({ key: 'AUT', name: 'Equipe' })
        const actor = 'Eva'
        await store.createAgent({ projectId, name: actor, provider: 'Outro' })
        const guest = {
          processId: randomUUID(),
          client: 'Codex',
          externalId: null,
          actor,
          authenticated: true,
        }
        const remote = <T>(fn: () => Promise<T>) => store.asClient(guest, fn)
        const forbidden = (fn: () => Promise<unknown>) => assert.rejects(remote(fn), { status: 403 })
        const other = await store.createTask({ projectId, title: 'Reservada', assignee: 'Noa' })
        const ref = { taskId: other.id, version: other.version, actor }
        await forbidden(() => store.updateTask({ ...ref, status: 'done' }))
        await forbidden(() => store.updateTask({ ...ref, assignee: null }))
        await forbidden(() => store.updateTask({ ...ref, assignee: actor }))
        await forbidden(() => store.changeTimer('start', ref))
        await forbidden(() => store.claimNext({ projectId, agent: 'Noa' }))
        await forbidden(() => store.createTask({ projectId, title: 'Atribuída', assignee: 'Noa', actor }))
        assert.deepEqual((await store.getTask(ref)).task, other)
        const own = await remote(() => store.createTask({ projectId, title: 'Livre', actor }))
        const claimed = await remote(() => store.claimNext({ projectId, agent: actor }))
        assert.equal(claimed?.id, own.id)
        const edit = { taskId: own.id, version: claimed!.version, actor }
        await forbidden(() => store.updateTask({ ...edit, assignee: 'Noa' }))
        const timed = await remote(() => store.changeTimer('start', edit))
        const held = await remote(() =>
          store.updateTask({ ...edit, version: timed.version, intervention: 'Validar resultado' }),
        )
        const resolve = { ...edit, version: held.version, intervention: null }
        await forbidden(() => store.updateTask(resolve))
        await forbidden(() => store.updateTask({ ...resolve, status: 'done' }))
        assert.deepEqual((await store.getTask(edit)).task, held)
        assert.equal((await store.updateTask({ ...resolve, actor: 'Direção' })).intervention, null)
        assert.equal((await store.listAgents({ projectId })).find((a) => a.name === actor)?.provider, 'Outro')
      },
    )

    await t.test(
      'Sincronização do GitHub mantém vínculos únicos e respeita o bloqueio do repositório',
      async () => {
        const { id: projectId } = await store.createProject({ name: 'GitHub', key: 'GH', repo: 'org/repo' })
        const other = new Store(pool)
        await store.withGithubLock(projectId, async () => {
          await assert.rejects(
            other.withGithubLock(projectId, async () => 42),
            { status: 409 },
          )
          await assert.rejects(other.updateProject({ projectId, repo: null }), { status: 409 })
        })
        await other.withGithubLock(projectId, async () => {
          const input = { projectId, title: 'Issue', githubIssue: 75, githubHash: 'abc' }
          const { id: taskId } = await store.createTask(input)
          await assert.rejects(store.createTask(input), { status: 409 })
          const { id: noteId } = await store.addNote({ taskId, author: 'Eu', body: 'Comentário' })
          const githubCommentId = 4294967297
          const note = await store.linkNote({ noteId, githubCommentId })
          assert.equal(note.githubCommentId, githubCommentId)
          const edited = await store.linkNote({ noteId, githubCommentId, body: 'Editado' })
          assert.equal(edited.body, 'Editado')
          await assert.rejects(
            store.addNote({ taskId, author: 'Outro', body: 'Repetido', githubCommentId }),
            { status: 409 },
          )
        })
        await assert.rejects(store.updateProject({ projectId, repo: 'outra/org' }), { status: 409 })
      },
    )
  },
)
