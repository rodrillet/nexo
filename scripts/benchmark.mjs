// Execute com npm run benchmark. A criação e a limpeza do PostgreSQL ficam em test-postgres.sh.
import assert from 'node:assert/strict'
import { lstatSync } from 'node:fs'
import { dirname } from 'node:path'
import { database } from '../server/connection.ts'

const { NEXO_HOME: home, NEXO_TEST_DATABASE_URL: url } = process.env
const work = home && dirname(home)
if (
  !/^\/tmp\/nexo-tests\.[A-Za-z0-9]{8}\/home$/.test(home) ||
  url !== `postgresql://nexo_test@localhost:55792/postgres?host=${work}` ||
  !lstatSync(work).isDirectory() ||
  !lstatSync(work + '/.s.PGSQL.55792').isSocket()
)
  throw Error('Execute npm run benchmark para criar um banco de testes isolado.')

const samples = 20
const { store, pool, close } = await database({ DATABASE_URL: url })

async function seed(id, first, last) {
  await pool.query(
    `
    INSERT INTO nexo_tasks ("projectId", number, title, description, status, "columnId", priority,
      labels, assignee, "lastAgent", position, handoff, "startedAt", "completedAt", steps)
    SELECT $1, n, 'Conferir integração do projeto '||n,
      'Validar o resultado da atualização de tarefas e confirmar o estado das dependências.',
      lane, lane, 'medium', ARRAY['API','Integração'], 'Vega', 'Vega', (n-1)/4,
      'Revisar cobertura dos testes antes de integrar.',
      CASE WHEN lane <> 'todo' THEN now() - interval '1 hour' END,
      CASE WHEN lane = 'done' THEN now() END,
      '[{"title":"Conferir resultado","done":true},{"title":"Registrar análise","done":false}]'
    FROM generate_series($2::int,$3::int) n
    CROSS JOIN LATERAL (SELECT (ARRAY['todo','doing','review','done'])[(n-1)%4+1] AS lane) cols
  `,
    [id, first, last],
  )
  const range = 't."projectId"=$1 AND t.number BETWEEN $2 AND $3'
  await pool.query(
    `
    INSERT INTO nexo_notes ("taskId", author, kind, body)
    SELECT t.id,'Vega', CASE WHEN k=1 THEN 'analysis' ELSE 'comment' END,
      'Verificação '||k||' da tarefa '||t.number||'. Testes de integração concluídos no banco temporário.'
    FROM nexo_tasks t CROSS JOIN generate_series(1,3) k WHERE ${range}
  `,
    [id, first, last],
  )
  await pool.query(
    `
    INSERT INTO nexo_sessions ("taskId","processId",agent,client,model,"externalId","startedAt","lastSeenAt","endedAt")
    SELECT t.id,gen_random_uuid(),'Vega','Codex','modelo de teste','exec-'||t.number||'-'||k,
      now()-(k*10+5)*interval '1 min',now()-k*interval '10 min',now()-k*interval '10 min'
    FROM nexo_tasks t CROSS JOIN generate_series(1,2) k WHERE ${range}
  `,
    [id, first, last],
  )
  await pool.query(
    `
    INSERT INTO nexo_activity ("projectId","taskId",actor,action)
    SELECT t."projectId",t.id,'Vega','criou BEN-'||t.number FROM nexo_tasks t WHERE ${range}
  `,
    [id, first, last],
  )
  await pool.query('ANALYZE')
}

// Capture o SQL efetivamente emitido pelo Store em uma execução fora do cronômetro.
async function explain(read) {
  const statements = []
  const query = pool.query
  pool.query = function (sql, values, ...rest) {
    const text = typeof sql === 'string' ? sql : sql.text
    if (/^\s*(SELECT|WITH)\b/i.test(text)) statements.push([text, sql.values ?? values])
    return query.call(this, sql, values, ...rest)
  }
  try {
    await read()
  } finally {
    pool.query = query
  }
  assert.ok(statements.length)
  const plans = []
  for (const [sql, values] of statements) {
    const { rows } = await pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, values)
    plans.push(rows[0]['QUERY PLAN'][0])
  }
  for (const plan of plans.sort((a, b) => b['Execution Time'] - a['Execution Time'])) {
    console.log(
      'PostgreSQL',
      plan['Execution Time'],
      'ms de execução,',
      plan.Plan['Shared Hit Blocks'],
      'blocos em cache,',
      plan.Plan['Temp Written Blocks'],
      'blocos temporários gravados',
    )
    const nodes = (n) => [n, ...(n.Plans ?? []).flatMap(nodes)]
    for (const sub of nodes(plan.Plan)
      .filter((n) => n['Subplan Name'])
      .sort((a, b) => cost(b) - cost(a))
      .slice(0, 3)) {
      const scans = nodes(sub)
        .filter((n) => n['Relation Name'])
        .map((n) => n['Relation Name'] + ' (' + n['Node Type'] + ', ' + n['Actual Rows'] + ' linhas)')
      console.log(' ', cost(sub).toFixed(2), 'ms', sub['Node Type'], scans.join(', '))
    }
    if (process.env.NEXO_EXPLAIN === '1') console.log(JSON.stringify(plan, null, 2))
  }
}
const cost = (node) => node['Actual Total Time'] * node['Actual Loops']
const percentile = (times, p) => times.toSorted((a, b) => a - b)[Math.ceil(p * times.length) - 1].toFixed(2)

// Compare os dois JSONs antes que as atualizações do teste alterem a auditoria.
async function compare(projectId, size) {
  const full = await store.board(projectId)
  assert.equal(full.tasks.length, size)
  assert.equal(full.notes.length, size * 3)
  assert.equal(full.sessions.length, size * 2)
  const bytes = { board: Buffer.byteLength(JSON.stringify(full)) }
  if (typeof store.boardSummary === 'function') {
    const summary = await store.boardSummary(projectId)
    assert.deepEqual(summary.tasks, full.tasks)
    assert.deepEqual(summary.notes, [])
    assert.deepEqual(summary.sessions, [])
    assert.equal(Object.keys(summary.noteCounts).length, size)
    for (const task of summary.tasks) assert.equal(summary.noteCounts[task.id], 3)
    bytes.boardSummary = Buffer.byteLength(JSON.stringify(summary))
  }
  return bytes
}

async function measure(method, projectId, size, bytes) {
  const read = () => store[method](projectId)
  const opens = [],
    updates = []
  let task = (await read()).tasks.find((t) => t.number === 2)
  for (let i = 0; i < samples; i++) {
    let start = performance.now()
    const board = await read()
    JSON.stringify(board)
    opens.push(performance.now() - start)
    start = performance.now()
    task = await store.updateTask({
      taskId: task.id,
      version: task.version,
      priority: i % 2 ? 'medium' : 'high',
    })
    const refreshed = await read()
    JSON.stringify(refreshed)
    updates.push(performance.now() - start)
    assert.equal(refreshed.tasks.find((t) => t.id === task.id).version, task.version)
  }
  console.log(
    [
      size,
      method,
      bytes,
      ...[opens, updates].flatMap((times) => [percentile(times, 0.5), percentile(times, 0.95)]),
    ].join(' | '),
  )
  await explain(read)
}

try {
  assert.equal((await store.listProjects()).length, 0)
  const { id } = await store.createProject({ name: 'Quadro temporário', key: 'BEN' })
  await pool.query(`INSERT INTO nexo_agents ("projectId",name,provider) VALUES ($1,'Vega','Codex')`, [id])
  console.log(
    process.version,
    (await pool.query('SHOW server_version')).rows[0].server_version,
    samples,
    'amostras',
  )
  console.log(
    'Tarefas | método | bytes | abrir p50 | abrir p95 | salvar e recarregar p50 | salvar e recarregar p95 (ms)',
  )
  let first = 1
  for (const size of [100, 1000, 5000]) {
    await seed(id, first, size)
    first = size + 1
    const bytes = await compare(id, size)
    for (const [method, length] of Object.entries(bytes)) await measure(method, id, size, length)
  }
} finally {
  await close()
}
