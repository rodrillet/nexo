import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'
import { Store } from '../server/store.js'

const connectionString = process.env.NEXO_TEST_DATABASE_URL

// Casos tirados da auditoria do quadro real (NEX-95): cada um reproduz uma
// linha do tempo em que as métricas divergiam do que aconteceu.
test(
  'Métricas batem com a linha do tempo em retomadas, reaberturas e sessões sem duração',
  { skip: !connectionString && 'Defina NEXO_TEST_DATABASE_URL para os testes de integração.' },
  async (t) => {
    const namespace = 'nexo_audit_' + randomUUID().replaceAll('-', '')
    const admin = new Pool({ connectionString })
    await admin.query('CREATE SCHEMA ' + namespace)
    const pool = new Pool({ connectionString, options: '-c search_path=' + namespace, max: 4 })
    t.after(async () => {
      await pool.end()
      await admin.query('DROP SCHEMA ' + namespace + ' CASCADE')
      await admin.end()
    })
    const store = new Store(pool)
    await store.migrate()
    const { id: projectId } = await store.createProject({ name: 'Auditoria', key: 'AUD' })

    /** Cria a tarefa e troca o histórico pelas mudanças de etapa informadas (horas atrás). */
    async function task(title: string, moves: [hoursAgo: number, to: string][], started?: number) {
      const { id } = await store.createTask({ projectId, title })
      await pool.query('DELETE FROM nexo_activity WHERE "taskId"=$1', [id])
      let from: string | null = null
      for (const [ago, to] of moves) {
        await pool.query(
          `INSERT INTO nexo_activity ("projectId","taskId",actor,action,"fromStatus","toStatus","createdAt")
          VALUES ($1,$2,'Dev','moveu',$3,$4,now()-make_interval(secs => $5))`,
          [projectId, id, from, to, ago * 3600],
        )
        from = to
      }
      const last = moves.at(-1)
      if (last?.[1] === 'done' || started !== undefined)
        await pool.query(
          `UPDATE nexo_tasks SET status='done',"columnId"='done',position=1000+number,
            "startedAt"=now()-make_interval(secs => $2::float8),"completedAt"=now()-make_interval(secs => $3)
          WHERE id=$1`,
          [id, started === undefined ? null : started * 3600, (last?.[0] ?? 2) * 3600],
        )
      return id
    }

    // Revisão longa (NEX-73): meia hora em andamento e 7,5 h em revisão.
    const review = await task(
      'Revisão longa',
      [
        [10, 'todo'],
        [9, 'doing'],
        [8.5, 'review'],
        [1, 'done'],
      ],
      9,
    )
    // Reaberta (WAAP-9): o início era zerado e o primeiro trecho sumia do ciclo.
    await task(
      'Reaberta',
      [
        [50, 'doing'],
        [49, 'done'],
        [48, 'todo'],
        [3, 'doing'],
        [1, 'done'],
      ],
      3,
    )
    // Voltou da revisão (IAPP-25): retrabalho.
    await task(
      'Voltou da revisão',
      [
        [6, 'doing'],
        [5, 'review'],
        [4, 'doing'],
        [2, 'review'],
        [1, 'done'],
      ],
      6,
    )
    // Concluída sem passar por andamento (NEX-89): fica fora do ciclo e é contada à parte.
    await task('Direto para concluído', [
      [3, 'todo'],
      [1, 'done'],
    ])
    // Anterior ao registro de etapas: vale início e conclusão.
    const old = await task('Sem histórico', [], 4)
    await pool.query(`UPDATE nexo_tasks SET "completedAt"=now()-interval '2 hours' WHERE id=$1`, [old])

    const run = (
      agent: string,
      from: string,
      to: string,
      extra: { client?: string; environment?: string; model?: string; usage?: object } = {},
    ) =>
      pool.query(
        `INSERT INTO nexo_sessions ("processId","taskId",agent,client,environment,model,usage,"startedAt","lastSeenAt","endedAt")
        VALUES ($1,$2,$3,$4,$5,$6,$7,${from},${to},${to})`,
        [
          randomUUID(),
          review,
          agent,
          extra.client ?? 'claude-code',
          extra.environment ?? null,
          extra.model ?? null,
          extra.usage ? JSON.stringify(extra.usage) : null,
        ],
      )
    const since = `(date_trunc('day',now() AT TIME ZONE 'UTC')-interval '13 days') AT TIME ZONE 'UTC'`
    // Criar ou comentar abre sessão já encerrada: não é execução.
    await run('Criador', `now()-interval '9 hours'`, `now()-interval '9 hours'`)
    await run('Dev', `now()-interval '9 hours'`, `now()-interval '8 hours 30 minutes'`, {
      environment: 'Orca',
      model: 'm1',
    })
    // Fora da janela inteira e atravessando o início dela: só conta o que cai dentro.
    await run('Dev', `${since}-interval '10 days'`, `${since}-interval '9 days'`, { environment: 'Orca' })
    await run('Dev', `${since}-interval '1 hour'`, `${since}+interval '2 hours'`, {
      environment: 'Orca',
      model: 'm1',
    })
    await run('Bot', `now()-interval '2 hours'`, `now()-interval '105 minutes'`, {
      client: 'cursor-vscode',
      usage: { costUsd: 1.5, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
    })

    const m = await store.metrics({ projectId, timeZone: 'UTC' })
    // Ciclos: 8 h, 3 h (1 + 2, sem as 45 h parada), 5 h e 2 h.
    assert.equal(m.cycleSample, 4)
    assert.equal(m.medianCycleHours, 4)
    assert.equal(m.averageCycleHours, 4.5)
    assert.equal(m.doneWithoutStart, 1)
    assert.equal(m.averageReviewHours, 3.17)
    assert.deepEqual(m.stageHours, { todo: 16, doing: 2.17, review: 4.75, sample: 4 })
    assert.deepEqual(m.rework, { returns: 2, tasks: 2 })
    assert.deepEqual(m.agentHours, [
      { agent: 'Dev', tasks: 1, sessions: 2, hours: 2.5, costUsd: null },
      { agent: 'Bot', tasks: 1, sessions: 1, hours: 0.25, costUsd: 1.5 },
    ])
    assert.deepEqual(m.byOrigin, [
      { origin: 'Orca', tasks: 1, sessions: 2, hours: 2.5 },
      { origin: 'Cursor', tasks: 1, sessions: 1, hours: 0.25 },
    ])
    assert.deepEqual(m.byModel, [
      { model: 'm1', tasks: 1, sessions: 2, hours: 2.5 },
      { model: null, tasks: 1, sessions: 1, hours: 0.25 },
    ])
    assert.deepEqual(m.usageCoverage, { sessions: 3, withUsage: 1 })

    // Assumir movendo o cartão pelo MCP inicia o cronômetro, como claim_next; no app, não.
    const mine = await store.createTask({ projectId, title: 'Assumida pelo MCP' })
    const moved = await store.asClient(
      { processId: randomUUID(), client: 'claude-code', externalId: null },
      () =>
        store.updateTask({
          taskId: mine.id,
          version: mine.version,
          status: 'doing',
          actor: 'Dev',
          assignee: 'Dev',
        }),
    )
    assert.ok(moved.timerStartedAt)
    // E abre a execução, como o claim: sessão viva do agente na tarefa.
    const runs = await store.listSessions({ projectId, taskId: mine.id })
    assert.deepEqual(
      runs.map((s) => [s.agent, s.active]),
      [['Dev', true]],
    )
    const manual = await store.createTask({ projectId, title: 'Movida no app' })
    const dragged = await store.updateTask({ taskId: manual.id, version: manual.version, status: 'doing' })
    assert.equal(dragged.timerStartedAt, null)
  },
)
