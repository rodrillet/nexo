import { strict as assert } from 'node:assert'
import pg from 'pg'
export async function attentionTest(page, shot, url) {
  const uri = new URL(process.env.NEXO_TEST_DATABASE_URL)
  assert.equal(uri.searchParams.get('host') + '/home', process.env.NEXO_HOME)
  const db = new pg.Client({ connectionString: uri.href })
  const post = async (op, data = {}) => {
    const r = await page.request.post(url + op, { data })
    assert.ok(r.ok(), op + ' ' + r.status())
    return r.json()
  }
  const { desktopId } = await post('init')
  assert.ok(desktopId)
  const { id: projectId } = await post('create_project', { key: 'PND', name: 'Pendências externas' })
  const first = (await post('list_projects'))[0].id
  await page.addInitScript(() => {
    window.alerts = []
    window.webkit = {
      messageHandlers: {
        nexoNotify: { postMessage: (text) => window.alerts.push(text) },
        nexoInbox: { postMessage: (raw) => (window.pending = JSON.parse(raw)) },
      },
    }
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  })
  const reset = async (sound) => {
    await post('settings', { sound, last: first })
    await page.reload()
    await page.waitForFunction(() => window.pending && document.querySelector('.live:not(.disconnected)'))
  }
  const create = (title) =>
    post('create_task', { title, projectId, intervention: 'Revisar pedido', interventionMemberId: desktopId })
  const pending = (title) =>
    page.waitForFunction((t) => window.pending?.items.some((r) => r.title.includes(t)), title)
  const alerts = () => page.evaluate(() => window.alerts.length)
  const dialog = page.locator('dialog[open]')
  await db.connect()
  try {
    await reset(false)
    await page.waitForLoadState('networkidle')
    let loads = 0
    page.on('request', (r) => {
      if (r.url() === url + 'board') loads++
    })
    const item = await create('Revisar proposta')
    await pending(item.title)
    assert.equal(await alerts(), 0)
    assert.equal(loads, 0)
    await page.locator('.request-toast button').first().click()
    await dialog.getByText(item.title, { exact: true }).first().waitFor()
    await dialog.getByText('Revisar pedido').waitFor()
    await page.keyboard.press('Escape')
    await reset(true)
    assert.equal(await alerts(), 0)
    const second = await create('Validar dados')
    await pending(second.title)
    assert.equal(await alerts(), 1)
    await page.getByLabel('Pedidos de intervenção', { exact: true }).click()
    await page.locator('.inbox-option').filter({ hasText: second.title }).waitFor()
    await shot('attention')
    await page.keyboard.press('Escape')
    const lost = await db.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='nexo' AND datname=current_database() AND query='LISTEN nexo_change'",
    )
    assert.equal(lost.rowCount, 1)
    await page.locator('.live.disconnected').waitFor()
    const offline = await create('Revisar após reconectar')
    await page.locator('.live:not(.disconnected)').waitFor()
    await pending(offline.title)
    assert.equal(await alerts(), 2)
    await post('update_task', { taskId: offline.id, version: offline.version, title: 'Dados revisados' })
    await pending('Dados revisados')
    assert.equal(await alerts(), 2)
    await page.evaluate(
      (id) => window.dispatchEvent(new CustomEvent('nexo-request', { detail: id })),
      offline.requestId,
    )
    await dialog.getByText('Dados revisados', { exact: true }).first().waitFor()
    await dialog.getByText('Marcar como resolvida').click()
    await page.waitForFunction((id) => !window.pending.items.some((i) => i.id === id), offline.requestId)
    await page.keyboard.press('Escape')
    await db.query(
      `INSERT INTO nexo_notes ("taskId",author,kind,body,"createdAt") SELECT $1,'Luz','analysis','Nota de teste '||n,now()-n*interval '1 min' FROM generate_series(1,61)n`,
      [item.id],
    )
    await post('add_note', { taskId: item.id, author: 'Luz', body: 'Recebida agora' })
    await page.locator('[data-card]').filter({ hasText: item.title }).first().click()
    await dialog.getByText('Discussão (62)').waitFor()
    await dialog.getByText('Recebida agora').waitFor()
    const more = dialog.getByRole('button', { name: 'Carregar mais' })
    await more.click()
    await dialog.getByText('Nota de teste 58', { exact: true }).waitFor()
    await post('add_note', { taskId: item.id, author: 'Luz', body: 'Durante a consulta' })
    await dialog.getByText('Discussão (63)').waitFor()
    await dialog.getByText('Durante a consulta').waitFor()
    await dialog.getByText('Nota de teste 58', { exact: true }).waitFor()
    if (await more.isVisible()) await more.click()
    await dialog.getByText('Nota de teste 61', { exact: true }).waitFor()
    assert.equal(await dialog.locator('article').count(), 63)
    await page.keyboard.press('Escape')
    await db.query(`CREATE TABLE nexo_backup_health(singleton boolean primary key,checked_at timestamptz,valid_at timestamptz,bytes bigint,last_attempt_ok boolean);
    INSERT INTO nexo_backup_health VALUES(true,now(),now()-interval '1 day',2097152,false)`)
    await page.getByRole('button', { name: 'Sistema', exact: true }).click()
    await dialog.getByText(/Restauração verificada/).waitFor()
    await dialog.getByText(/Última tentativa falhou/).waitFor()
    await shot('monitor-backup')
    await db.query('UPDATE nexo_backup_health SET last_attempt_ok=true,valid_at=now()')
    await dialog.getByTitle('Atualizar diagnóstico').click()
    await dialog.getByText(/Última tentativa falhou/).waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    console.log('Último backup válido e alerta de falha no monitor OK')
    console.log('Paginação e chegada de nota no cartão aberto OK')
    console.log('Pedidos entre projetos, janela oculta simulada, som, reconexão, abertura e resolução OK')
  } finally {
    await db.end()
  }
}
