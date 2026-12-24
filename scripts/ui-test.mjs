import { antigravityTest } from './antigravity-test.mjs'
import { attentionTest } from './attention-test.mjs'
import { draftsTest } from './drafts-test.mjs'
import { workspaceTest } from './workspace-test.mjs'
import { manageTest } from './management-test.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import pg from 'pg'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { mkdirSync, realpathSync } from 'node:fs'
if (!process.env.NEXO_HOME?.startsWith('/tmp/nexo-tests.'))
  throw Error('Use npm run test:ui em ambiente descartável.')
mkdirSync(process.env.NEXO_HOME, { recursive: true })
mkdirSync('build/check', { recursive: true })
const server = spawn(process.execPath, ['dist/server.cjs'], {
  env: {
    ...process.env,
    HOME: realpathSync(process.env.NEXO_HOME),
    NEXO_DISABLE_GITHUB: '1',
    NEXO_MCP_PORT: '0',
  },
  stdio: ['pipe', 'pipe', 'inherit'],
})
let browser
try {
  const [line] = await once(server.stdout, 'data')
  const url = line.toString().trim().slice(9)
  assert(url.startsWith('http://127.0.0.1:'), line.toString())
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR' })
  page.setDefaultTimeout(16000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 140))
  })
  const button = (name) =>
    page
      .getByRole('button', { name, exact: true })
      .or(page.getByRole('menuitem', { name, exact: true }))
      .or(page.getByRole('tab', { name, exact: true }))
      .or(page.getByRole('menuitemradio', { name, exact: true }))
      .first()
  const shot = async (name, pageOverride) => {
    const target = pageOverride || page
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(350)
    await target.screenshot({ path: 'build/check/' + name + '.png' })
  }
  await page.goto(url)
  await page.locator('[data-card]').first().waitFor()
  // Cabeçalho compacto: o primeiro cartão fica perto do topo.
  const firstCard = async () => Math.round((await page.locator('[data-card]').first().boundingBox()).y)
  assert.ok((await firstCard()) <= 150, 'primeiro cartão a ' + (await firstCard()) + ' px')
  console.log('Primeiro cartão em 1440 × 900: ' + (await firstCard()) + ' px')
  await shot('board')
  await page.setViewportSize({ width: 1024, height: 670 })
  await shot('small')
  await page.setViewportSize({ width: 780, height: 560 })
  await shot('mini')
  console.log('Primeiro cartão em 780 × 560: ' + (await firstCard()) + ' px')
  assert.ok((await firstCard()) <= 145, 'primeiro cartão a 780 px em ' + (await firstCard()) + ' px')
  // Abaixo de 980 px e com contraste alto, para conferir a olho.
  await page.setViewportSize({ width: 900, height: 640 })
  await shot('narrow-900')
  await page.evaluate(() => (document.querySelector('.app').dataset.contrast = 'high'))
  await shot('contrast-high')
  await page.evaluate(() => delete document.querySelector('.app').dataset.contrast)
  await page.setViewportSize({ width: 2560, height: 1200 })
  await shot('wide')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByText('Implementar webhooks de pagamento', { exact: true }).click()
  await shot('task')
  await page.keyboard.press('Escape')
  console.log('Interface carregada', errors)
  {
    // Faixa de agentes: sem sessão viva, quem tem tarefa em andamento aparece como desconectado.
    const agentsNow = page.getByRole('region', { name: 'Agentes agora' })
    await agentsNow.getByText('nenhum em execução').waitFor()
    const away = agentsNow.locator('li[data-state="away"]').filter({ hasText: 'Atlas' })
    await away.getByText(/Desconectado/).waitFor()
    // Ociosos vêm agrupados num resumo e só aparecem ao expandir; a escolha fica lembrada.
    assert.equal(await agentsNow.locator('li[data-state="idle"]').count(), 0)
    await shot('agents-away')
    await agentsNow.getByRole('button', { name: /^\+\d+ ocioso/ }).click()
    assert.ok((await agentsNow.locator('li[data-state="idle"]').count()) > 0)
    assert.equal(await page.evaluate(() => localStorage.getItem('nexo-agents-idle')), 'open')
    await shot('agents-idle')
    await agentsNow.getByRole('button', { name: 'Ocultar ociosos' }).click()
    assert.equal(await agentsNow.locator('li[data-state="idle"]').count(), 0)
    await away.getByRole('button').click()
    await page.locator('dialog[open]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    await agentsNow.getByRole('button', { name: /Agentes agora/ }).click()
    assert.equal(await agentsNow.locator('li').count(), 0)
    await agentsNow.getByRole('button', { name: /Agentes agora/ }).click()
    await agentsNow.locator('li').first().waitFor()
    console.log('Agentes agora: desconectado, ociosos agrupados, abrir tarefa e recolher OK')
  }
  {
    const rules = page.locator('.rules-box')
    await rules.getByRole('button', { name: 'Regras', exact: true }).click()
    await rules.getByLabel('Nova regra').fill('Release espera o ok do dono')
    await rules.getByRole('button', { name: 'Adicionar' }).click()
    await rules.getByRole('button', { name: 'Regras · 1' }).waitFor()
    assert.equal(await rules.getByLabel('Nova regra').inputValue(), '')
    await shot('rules')
    await page.setViewportSize({ width: 780, height: 560 })
    await shot('rules-mini')
    await page.setViewportSize({ width: 1440, height: 900 })
    await rules.getByRole('button', { name: 'Remover regra: Release espera o ok do dono' }).click()
    await rules.getByRole('button', { name: 'Regras', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await rules.getByRole('dialog').waitFor({ state: 'detached' })
    console.log('Regras do projeto: adicionar, contar e remover OK')
  }
  {
    await button('Memória').click()
    await page.getByRole('heading', { name: 'Nenhuma memória ainda' }).waitFor()
    const add = async (title, body) => {
      await button('Nova memória').click()
      const form = page.locator('dialog[open]')
      await form.getByLabel('Título').fill(title)
      await form.getByLabel('Resumo').fill('Vale para toda publicação')
      await form.getByLabel('Texto').fill(body)
      await form.getByRole('button', { name: 'Salvar memória' }).click()
      await page.getByRole('article', { name: title }).waitFor()
    }
    await add('Backup diário', 'Roda às 3h na VPS.')
    await add('Deploy na VPS', 'Confira [[backup-diario]] antes. Depois, [[ainda-nao-existe]].')
    // Resumo igual não basta para o aviso de nota parecida.
    assert.equal(await page.getByText('Já há notas parecidas').count(), 0)
    await shot('memory')
    await page.evaluate(() => (document.querySelector('.app').dataset.theme = 'light'))
    await shot('memory-light')
    await page.evaluate(() => (document.querySelector('.app').dataset.theme = 'dark'))
    await page.setViewportSize({ width: 780, height: 560 })
    await shot('memory-mini')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByLabel('Buscar na memória').fill('publicacao deploy')
    await page.getByRole('navigation', { name: 'Memórias' }).getByText('Deploy na VPS').click()
    await page.getByRole('article').getByRole('button', { name: 'backup-diario' }).click()
    const note = page.getByRole('article', { name: 'Backup diário' })
    await note.getByText('Citada em').waitFor()
    await note.getByRole('button', { name: 'Editar memória' }).click()
    await page.locator('dialog[open]').getByLabel('Texto').fill('Roda às 4h na VPS.')
    await page.locator('dialog[open]').getByRole('button', { name: 'Salvar memória' }).click()
    await note.getByText('Roda às 4h na VPS.').waitFor()
    await note.getByText('Versões anteriores · 1').click()
    await note.getByRole('button', { name: /^Versão 1/ }).click()
    await note.getByText('Roda às 3h na VPS.').waitFor()
    await note.getByRole('button', { name: 'Restaurar esta' }).click()
    await note.getByText('Versões anteriores · 2').waitFor()
    await button('Importar').click()
    await page.getByText('Nenhuma memória do Claude Code encontrada neste Mac.').waitFor()
    await page.keyboard.press('Escape')
    for (const name of ['Backup diário', 'Deploy na VPS']) {
      await page.getByLabel('Buscar na memória').fill(name)
      await page.getByRole('navigation', { name: 'Memórias' }).getByText(name, { exact: true }).click()
      await page.getByRole('article', { name }).getByRole('button', { name: 'Apagar memória' }).click()
      await page.locator('dialog[open]').getByRole('button', { name: 'Apagar memória' }).click()
      await page.getByRole('article').waitFor({ state: 'detached' })
    }
    await page.getByLabel('Buscar na memória').fill('')
    await page.getByRole('heading', { name: 'Nenhuma memória ainda' }).waitFor()
    await page
      .locator('.nav-item')
      .filter({ hasText: /^Tarefas/ })
      .click()
    await page.locator('[data-card]').first().waitFor()
    console.log('Memória: criar, ligar, buscar, versões, restaurar e apagar OK')
  }
  {
    // Pedido de intervenção aparece na faixa do quadro e na barra lateral, sem mudar de etapa.
    const post = async (op, data = {}) => {
      const r = await page.request.post(url + op, { data })
      assert.ok(r.ok(), op + ' ' + r.status())
      return r.json()
    }
    const projectId = (await post('list_projects'))[0].id
    const asked = await post('create_task', {
      projectId,
      title: 'Escolher o plano de preços',
      status: 'doing',
      assignee: 'Atlas',
      intervention: 'Mensal ou anual como padrão?',
    })
    const strip = page.getByRole('region', { name: 'Precisa de você' })
    await strip.getByText('Mensal ou anual como padrão?').waitFor()
    await page.locator('.needs-nav .nav-num', { hasText: /^1$/ }).waitFor()
    // Sem sessão viva, o cartão ainda mostra que o agente aguarda o dono.
    await page
      .locator('[data-card]')
      .filter({ hasText: 'Escolher o plano de preços' })
      .getByRole('img', { name: 'Aguardando você' })
      .waitFor()
    await shot('needs-you')
    await page.setViewportSize({ width: 780, height: 560 })
    await shot('needs-you-mini')
    await page.setViewportSize({ width: 1440, height: 900 })
    await strip.getByRole('textbox').fill('Anual, com desconto')
    await strip.getByRole('button', { name: /^Responder e resolver/ }).click()
    await strip.waitFor({ state: 'detached' })
    await page.locator('.needs-nav').waitFor({ state: 'detached' })
    const { task, notes } = await post('get_task', { taskId: asked.id })
    assert.equal(task.intervention, null)
    assert.equal(task.status, 'doing')
    assert.equal(notes.at(-1).body, 'Anual, com desconto')
    const gone = await post('trash_task', { taskId: asked.id, version: task.version })
    await post('purge_task', { taskId: asked.id, version: gone.version, confirm: true })
    await page.locator('[data-card]').filter({ hasText: asked.title }).waitFor({ state: 'detached' })
    console.log('Precisa de você: faixa, contador, resposta e resolução OK')
    {
      // Caixa de entrada: itens de atenção de todos os projetos, teclado, adiar e responder.
      const need = await post('create_task', {
        projectId,
        title: 'Definir o limite de envio',
        status: 'doing',
        assignee: 'Atlas',
        intervention: 'Qual o limite diário?',
      })
      const late = await post('create_task', {
        projectId,
        title: 'Revisar o contrato antigo',
        dueDate: '2020-01-01',
      })
      const later = await post('create_task', {
        projectId,
        title: 'Trocar a chave antiga',
        dueDate: '2020-01-02',
      })
      await page.locator('nav .nav-alert', { hasText: /^1$/ }).waitFor()
      await page.locator('nav button').filter({ hasText: 'Caixa de entrada' }).click()
      const inbox = page.getByRole('region', { name: 'Caixa de entrada' })
      const row = (text) => inbox.locator('.att-row').filter({ hasText: text })
      await row('Definir o limite de envio').waitFor()
      await inbox.getByText('Qual o limite diário?').waitFor()
      await shot('inbox')
      await inbox.getByRole('tab', { name: /^Outras/ }).click()
      await row('Revisar o contrato antigo').click()
      await page.keyboard.press('j')
      await inbox.locator('.att-row.selected').filter({ hasText: 'Trocar a chave antiga' }).waitFor()
      await page.keyboard.press('k')
      await inbox.locator('.att-row.selected').filter({ hasText: 'Revisar o contrato antigo' }).waitFor()
      await page.keyboard.press('u')
      await inbox.locator('.att-row.read').filter({ hasText: 'Revisar o contrato antigo' }).waitFor()
      await page.keyboard.press('h')
      await page.getByRole('menuitem', { name: 'Por 1 hora' }).click()
      await row('Revisar o contrato antigo').waitFor({ state: 'detached' })
      await row('Trocar a chave antiga').click()
      await page.keyboard.press('Backspace')
      await row('Trocar a chave antiga').waitFor({ state: 'detached' })
      await shot('inbox-other')
      await inbox.getByRole('tab', { name: /^Prioridade/ }).click()
      await inbox.getByRole('textbox').fill('Mil por dia')
      await inbox.getByRole('button', { name: 'Responder e resolver' }).click()
      await row('Definir o limite de envio').waitFor({ state: 'detached' })
      await page.locator('nav .nav-alert').waitFor({ state: 'detached' })
      await inbox.locator('.att-empty').getByRole('button', { name: 'Ir para o quadro' }).waitFor()
      await shot('empty-inbox')
      const solved = await post('get_task', { taskId: need.id })
      assert.equal(solved.task.intervention, null)
      assert.equal(solved.notes.at(-1).body, 'Mil por dia')
      // Vários pedidos do mesmo tipo: selecionar, confirmar e resolver de uma vez.
      const batch = []
      for (const title of ['Escolher o fuso padrão', 'Escolher a moeda padrão'])
        batch.push(
          await post('create_task', {
            projectId,
            title,
            status: 'doing',
            assignee: 'Atlas',
            intervention: title + '?',
          }),
        )
      for (const b of batch) await row(b.title).waitFor()
      for (const b of batch)
        await inbox
          .getByRole('checkbox', { name: 'Selecionar ' + 'ORB-' + String(b.number).padStart(2, '0') })
          .check()
      const bulk = inbox.locator('.att-bulk')
      await bulk.getByText('2 selecionados').waitFor()
      await shot('inbox-bulk')
      await bulk.getByRole('button', { name: 'Resolver todos' }).click()
      await bulk.getByRole('button', { name: 'Confirmar: resolver 2' }).click()
      for (const b of batch) await row(b.title).waitFor({ state: 'detached' })
      for (const b of batch) {
        const { task: done } = await post('get_task', { taskId: b.id })
        assert.equal(done.intervention, null)
        const gone = await post('trash_task', { taskId: b.id, version: done.version })
        await post('purge_task', { taskId: b.id, version: gone.version, confirm: true })
      }
      // Adiar e dispensar não mexem na tarefa.
      for (const t of [late, later]) {
        const { task: kept } = await post('get_task', { taskId: t.id })
        assert.equal(kept.version, t.version)
        const gone = await post('trash_task', { taskId: t.id, version: kept.version })
        await post('purge_task', { taskId: t.id, version: gone.version, confirm: true })
      }
      const gone = await post('trash_task', { taskId: need.id, version: solved.task.version })
      await post('purge_task', { taskId: need.id, version: gone.version, confirm: true })
      await page
        .locator('nav button')
        .filter({ hasText: /^Tarefas/ })
        .click()
      await page.locator('.board-scroll').waitFor()
      await page
        .locator('[data-card]')
        .filter({ hasText: /contrato antigo|chave antiga|limite de envio/ })
        .first()
        .waitFor({ state: 'detached' })
      console.log('Caixa de entrada: contador, teclado, lida, adiar, dispensar e responder OK')
    }
    // Coluna derivada "Atrasadas": prazo vencido aparece nela sem sair da etapa real.
    const overdue = await post('create_task', {
      projectId,
      title: 'Renovar o certificado',
      status: 'doing',
      dueDate: '2020-01-10',
    })
    const lateLane = page.getByRole('region', { name: 'Atrasadas' })
    await lateLane.getByText('Renovar o certificado').waitFor()
    assert.match(await lateLane.locator('.count').innerText(), /^1$/)
    await page.locator('[data-lane="doing"] [data-card]').filter({ hasText: overdue.title }).waitFor()
    await shot('late')
    // Em outro agrupamento a coluna derivada continua.
    await page.getByRole('button', { name: 'Exibição', exact: true }).click()
    await page.locator('.display-menu').getByRole('button', { name: 'Responsável', exact: true }).click()
    await lateLane.getByText('Renovar o certificado').waitFor()
    await page.locator('.display-menu').getByRole('button', { name: 'Voltar ao padrão' }).click()
    await page.keyboard.press('Escape')
    const closed = await post('update_task', { taskId: overdue.id, version: overdue.version, status: 'done' })
    await lateLane.waitFor({ state: 'detached' })
    const binned = await post('trash_task', { taskId: overdue.id, version: closed.version })
    await post('purge_task', { taskId: overdue.id, version: binned.version, confirm: true })
    await page.locator('[data-card]').filter({ hasText: overdue.title }).waitFor({ state: 'detached' })
    console.log('Atrasadas: coluna derivada, contador e saída ao concluir OK')
    // Teclado do quadro: andar entre cartões, agir com uma tecla e criar em linha.
    await page.locator('.top').click({ position: { x: 300, y: 8 } })
    await page.keyboard.press('j')
    const focusedCard = () =>
      page.evaluate(() => document.activeElement?.closest('[data-lane]')?.dataset.lane)
    assert.equal(await focusedCard(), 'todo')
    const firstTitle = await page.evaluate(
      () => document.activeElement?.querySelector('.task-title')?.textContent,
    )
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowRight')
    assert.equal(await focusedCard(), 'doing')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('k')
    assert.equal(
      await page.evaluate(() => document.activeElement?.querySelector('.task-title')?.textContent),
      firstTitle,
    )
    await page.keyboard.press('a')
    const keyMenu = page.getByRole('menu', { name: 'Menu de contexto' })
    await keyMenu.getByText('Atribuir a').waitFor()
    await keyMenu.getByRole('menuitem', { name: 'Atlas' }).click()
    await page
      .getByText(/atribuída a Atlas/)
      .first()
      .waitFor()
    await page.locator('[data-lane="todo"] [data-card]').first().focus()
    await page.keyboard.press('a')
    await keyMenu.getByRole('menuitem', { name: 'Luna' }).click()
    await page
      .getByText(/atribuída a Luna/)
      .first()
      .waitFor()
    await page.locator('[data-lane="todo"] [data-card]').first().focus()
    await page.keyboard.press('p')
    await keyMenu.getByText('Prioridade', { exact: true }).waitFor()
    assert.equal(await keyMenu.getByText('Mover para').count(), 0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('x')
    await page.locator('.batch-bar').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.batch-bar').waitFor({ state: 'detached' })
    await page.keyboard.press('F6')
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.agents-live')))
    await page.keyboard.press('Shift+F6')
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.board-scroll')))
    await page.locator('[data-lane="todo"] .add').click()
    const quickField = page.getByLabel('Nova tarefa em A fazer')
    await quickField.fill('Tarefa criada pelo teclado')
    await page.keyboard.press('Enter')
    const quickCard = page
      .locator('[data-lane="todo"] [data-card]')
      .filter({ hasText: 'Tarefa criada pelo teclado' })
    await quickCard.waitFor()
    assert.equal(await quickField.inputValue(), '')
    await shot('quick-add')
    await page.keyboard.press('Escape')
    await quickField.waitFor({ state: 'detached' })
    const quickId = await quickCard.getAttribute('data-card')
    const quickGone = await post('trash_task', { taskId: quickId, version: 1 })
    await post('purge_task', { taskId: quickId, version: quickGone.version, confirm: true })
    await quickCard.waitFor({ state: 'detached' })
    // D abre o prazo e L o campo de etiqueta, já no detalhe da tarefa.
    await page.locator('[data-lane="todo"] [data-card]').first().focus()
    await page.keyboard.press('d')
    await page.locator('dialog[open] .calendar').waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    await page.locator('[data-lane="todo"] [data-card]').first().focus()
    await page.keyboard.press('l')
    await page.waitForFunction(() => document.activeElement?.matches('dialog[open] .add-label input'))
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    console.log('Teclado: navegação, A, P, D, L, X, F6 e criação rápida OK')
    // Desfazer: mover de etapa e reatribuir voltam pelo botão do aviso e por ⌘Z.
    const undoCard = page.locator('[data-card]').filter({ hasText: 'Redesenhar tela de onboarding' })
    await page
      .locator('[data-lane="todo"] [data-card]')
      .filter({ hasText: 'Redesenhar tela de onboarding' })
      .focus()
    await page.keyboard.press('e')
    await keyMenu.getByRole('menuitem', { name: 'Em revisão' }).click()
    await page
      .locator('[data-lane="review"] [data-card]')
      .filter({ hasText: 'Redesenhar tela de onboarding' })
      .waitFor()
    await shot('undo')
    await page
      .locator('.toast')
      .getByRole('button', { name: /Desfazer/ })
      .click()
    await page
      .locator('[data-lane="todo"] [data-card]')
      .filter({ hasText: 'Redesenhar tela de onboarding' })
      .waitFor()
    await page.getByText('Ação desfeita').waitFor()
    assert.equal(
      await page.locator('[data-lane="todo"] [data-card]').nth(2).locator('.task-title').innerText(),
      'Redesenhar tela de onboarding',
    )
    await undoCard.focus()
    await page.keyboard.press('a')
    await keyMenu.getByRole('menuitem', { name: 'Otto' }).click()
    await undoCard.getByText('Otto').first().waitFor()
    await page.locator('.top').click({ position: { x: 300, y: 8 } })
    await page.keyboard.press('Meta+Z')
    await undoCard.getByText('Sem responsável').waitFor()
    {
      const undoButton = page.locator('.toast').getByRole('button', { name: /Desfazer/ })
      // Lixeira: a tarefa volta ao quadro pelo aviso.
      await undoCard.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Excluir tarefa' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Mover para a lixeira' }).click()
      await undoCard.waitFor({ state: 'detached' })
      await undoButton.click()
      await undoCard.waitFor()
      // Lote: duas tarefas movidas juntas voltam juntas.
      const pair = ['Redesenhar tela de onboarding', 'Criar limites por plano na API']
      for (const title of pair) {
        await page.locator('[data-lane="todo"] [data-card]').filter({ hasText: title }).focus()
        await page.keyboard.press('x')
      }
      await page.locator('.batch-bar').getByText('2 tarefas selecionadas').waitFor()
      await page.getByRole('button', { name: 'Mover selecionadas', exact: true }).click()
      await page.getByRole('option', { name: 'Em revisão' }).click()
      for (const title of pair)
        await page.locator('[data-lane="review"] [data-card]').filter({ hasText: title }).waitFor()
      await undoButton.click()
      for (const title of pair)
        await page.locator('[data-lane="todo"] [data-card]').filter({ hasText: title }).waitFor()
      await page.getByText('2 ações desfeitas').waitFor()
      // Conflito: se alguém mudou a tarefa depois, o desfazer recusa e avisa.
      await undoCard.focus()
      await page.keyboard.press('p')
      await keyMenu.getByRole('menuitem', { name: 'Urgente' }).click()
      await undoCard.getByText('Urgente').first().waitFor()
      const changed = await post('get_task', { taskId: await undoCard.getAttribute('data-card') })
      await post('update_task', {
        taskId: changed.task.id,
        version: changed.task.version,
        title: 'Redesenhar tela de onboarding',
        description: 'Mudou em outra janela.',
      })
      await undoButton.click()
      await page.getByText('Não deu para desfazer: a tarefa mudou nesse meio-tempo.').waitFor()
      const after = await post('get_task', { taskId: changed.task.id })
      assert.equal(after.task.priority, 'urgent')
      await post('update_task', {
        taskId: after.task.id,
        version: after.task.version,
        priority: changed.task.priority === 'urgent' ? 'medium' : changed.task.priority,
        description: changed.task.description,
      })
    }
    console.log('Desfazer: etapa pelo aviso, reatribuição por ⌘Z, lixeira, lote e conflito OK')
    // Opções de exibição: agrupar, esconder propriedade do cartão, lembrar e voltar ao padrão.
    const scroll = page.locator('.board-scroll')
    const displayMenu = page.locator('.display-menu')
    await page.getByRole('button', { name: 'Exibição', exact: true }).click()
    await displayMenu.getByRole('button', { name: 'Situação do agente', exact: true }).click()
    await page.locator('[data-lane="s:idle"] [data-card]').first().waitFor()
    assert.equal(await page.locator('[data-lane="s:running"] [data-card]').count(), 0)
    await displayMenu.getByRole('button', { name: 'Responsável', exact: true }).click()
    await page.locator('[data-lane="a:Atlas"] [data-card]').first().waitFor()
    await page.locator('[data-lane="a:"] [data-card]').first().waitFor()
    await displayMenu.getByRole('button', { name: 'Chave', exact: true }).click()
    assert.equal(await scroll.getAttribute('data-hide'), 'key')
    assert.equal(await page.locator('[data-card] .task-top > code').first().isVisible(), false)
    await shot('display')
    await page.keyboard.press('Escape')
    // Arrastar para outro grupo de responsável troca quem assume a tarefa.
    const lunaBefore = await page.locator('[data-lane="a:Luna"] [data-card]').count()
    const dragged = page.locator('[data-lane="a:Otto"] [data-card]').first()
    await dragged.dragTo(page.locator('[data-lane="a:Luna"] .lane-head'))
    await page.locator('[data-lane="a:Otto"] [data-card]').waitFor({ state: 'detached' })
    assert.equal(await page.locator('[data-lane="a:Luna"] [data-card]').count(), lunaBefore + 1)
    await page
      .locator('[data-lane="a:Luna"] [data-card]')
      .filter({ hasText: 'Configurar pipeline de deploy' })
      .dragTo(page.locator('[data-lane="a:Otto"] .lane-head'))
    await page.locator('[data-lane="a:Otto"] [data-card]').first().waitFor()
    // Recolher um grupo fora de etapa também fica guardado.
    await page.locator('[data-lane="a:Luna"] .lane-head .stage').click()
    await page.locator('[data-lane="a:Luna"] .lane-head .stage[aria-expanded="false"]').waitFor()
    await page.reload()
    await page.locator('.board-scroll[data-group="assignee"][data-hide="key"]').waitFor()
    await page.locator('[data-lane="a:Luna"] .lane-head .stage[aria-expanded="false"]').waitFor()
    await page.locator('[data-lane="a:Luna"] .lane-head .stage').click()
    await page.getByRole('button', { name: 'Exibição', exact: true }).click()
    await displayMenu.getByRole('button', { name: 'Voltar ao padrão' }).click()
    await page.locator('.board-scroll[data-group="stage"]').waitFor()
    await page.locator('[data-lane="doing"] [data-card]').first().waitFor()
    assert.equal(await scroll.getAttribute('data-hide'), null)
    await page.keyboard.press('Escape')
    console.log('Exibição: agrupar, esconder propriedade, arrastar entre grupos, lembrar e voltar OK')
    {
      // Visões salvas: guardar filtros e exibição com nome, alterar, voltar, reordenar e excluir.
      const filterButton = page.locator('.filter-box:not(.display-box)>button')
      const saveView = async (name) => {
        await filterButton.click()
        await page.getByRole('button', { name: 'Salvar como visão na barra lateral' }).click()
        await page.getByLabel('Nome da visão').fill(name)
        await page.getByRole('button', { name: 'Salvar visão', exact: true }).click()
        await page.locator('aside [data-view]').filter({ hasText: name }).waitFor()
      }
      await filterButton.click()
      await page.locator('.filter-box .checks').first().getByRole('button', { name: 'Alta' }).click()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Exibição', exact: true }).click()
      await displayMenu.getByRole('button', { name: 'Prioridade', exact: true }).first().click()
      await page.keyboard.press('Escape')
      await saveView('Só alta')
      const bar = page.locator('.view-bar')
      await bar.getByText('Só alta').waitFor()
      // Com filtro ativo a barra continua numa linha a 1440 px.
      {
        const [a, b] = [
          await page.locator('.toolbar .switch').boundingBox(),
          await page.getByRole('button', { name: 'Exibição', exact: true }).boundingBox(),
        ]
        assert.ok(Math.abs(a.y - b.y) < 8, 'barra em duas linhas com filtro')
      }
      assert.equal(await bar.getByText('alterada').count(), 0)
      await shot('views')
      // Mudar o quadro marca a visão como alterada; Voltar restaura o que foi salvo.
      await page.locator('.filter-chips button').first().click()
      await bar.getByText('alterada').waitFor()
      await bar.getByRole('button', { name: 'Voltar' }).click()
      await page.locator('.filter-chips button').filter({ hasText: 'Alta' }).waitFor()
      await bar.getByText('alterada').waitFor({ state: 'detached' })
      // Salvar alterações grava o estado novo na mesma visão.
      await page.getByRole('button', { name: 'Exibição', exact: true }).click()
      await displayMenu.getByRole('button', { name: 'Responsável', exact: true }).click()
      await page.keyboard.press('Escape')
      await bar.getByRole('button', { name: 'Salvar alterações' }).click()
      await bar.getByText('alterada').waitFor({ state: 'detached' })
      await bar.getByRole('button', { name: 'Sair da visão' }).click()
      await page.locator('.toolbar>.clear').click()
      await page.getByRole('button', { name: 'Exibição', exact: true }).click()
      await displayMenu.getByRole('button', { name: 'Voltar ao padrão' }).click()
      await page.keyboard.press('Escape')
      await saveView('Tudo aberto')
      await bar.getByRole('button', { name: 'Sair da visão' }).click()
      // A visão reabre com os mesmos filtros e agrupamento, inclusive depois de recarregar.
      await page.reload()
      await page
        .locator('aside [data-view]')
        .filter({ hasText: 'Só alta' })
        .getByRole('button')
        .first()
        .click()
      await page.locator('.board-scroll[data-group="assignee"]').waitFor()
      await page.locator('.filter-chips button').filter({ hasText: 'Alta' }).waitFor()
      // Arrastar troca a ordem na barra lateral.
      await page
        .locator('aside [data-view]')
        .filter({ hasText: 'Tudo aberto' })
        .dragTo(page.locator('aside [data-view]').filter({ hasText: 'Só alta' }))
      await page.waitForFunction(
        () => document.querySelector('aside [data-view]')?.textContent?.includes('Tudo aberto') ?? false,
      )
      // Link nexo://view abre a visão; renomear e excluir pela barra lateral.
      const viewId = await page
        .locator('aside [data-view]')
        .filter({ hasText: 'Tudo aberto' })
        .getAttribute('data-view')
      await page.evaluate(
        (d) => window.dispatchEvent(new CustomEvent('nexo-open', { detail: d })),
        'view/' + viewId,
      )
      await page.locator('.board-scroll[data-group="stage"]').waitFor()
      await bar.getByText('Tudo aberto').waitFor()
      for (const [name, action] of [
        ['Tudo aberto', 'Renomear'],
        ['Abertas agora', 'Excluir visão'],
        ['Só alta', 'Excluir visão'],
      ]) {
        await page.getByRole('button', { name: 'Opções da visão ' + name, exact: true }).click()
        await page.getByRole('menuitem', { name: action }).click()
        if (action === 'Renomear') {
          await page.getByLabel('Nome da visão').fill('Abertas agora')
          await page.keyboard.press('Enter')
          await page.locator('aside [data-view]').filter({ hasText: 'Abertas agora' }).waitFor()
        }
      }
      await page.locator('aside [data-view]').waitFor({ state: 'detached' })
      await bar.waitFor({ state: 'detached' })
      await page.getByRole('button', { name: 'Exibição', exact: true }).click()
      if (await displayMenu.getByRole('button', { name: 'Voltar ao padrão' }).count())
        await displayMenu.getByRole('button', { name: 'Voltar ao padrão' }).click()
      await page.keyboard.press('Escape')
      if (await page.locator('.toolbar>.clear').count()) await page.locator('.toolbar>.clear').click()
      await page.locator('.board-scroll[data-group="stage"]').waitFor()
      console.log('Visões: salvar, alterar, voltar, reabrir, reordenar, link, renomear e excluir OK')
    }
    // Sinal de verificação do PR no cartão: resultado dos checks ou testes registrados no PR.
    const db = new pg.Client({ connectionString: process.env.NEXO_TEST_DATABASE_URL })
    await db.connect()
    try {
      const title = 'Implementar webhooks de pagamento'
      const card = page.locator('[data-card]').filter({ hasText: title })
      const { rows } = await db.query(
        `SELECT t.id,p.repo FROM nexo_tasks t JOIN nexo_projects p ON p.id=t."projectId"
         WHERE p.id=$1 AND t.title=$2`,
        [projectId, title],
      )
      const refresh = () => db.query("SELECT pg_notify('nexo_change',$1)", [projectId])
      await db.query('UPDATE nexo_projects SET repo=$2 WHERE id=$1', [projectId, 'org/orbit'])
      await db.query(
        `INSERT INTO nexo_github_events ("taskId",kind,title,url,ref,author,state,"createdAt",metadata,checks)
         VALUES ($1,'pr','Webhooks','https://github.com/org/orbit/pull/7','#7','maia','open',now(),'{"draft":false}','fail')`,
        [rows[0].id],
      )
      await refresh()
      await card.getByRole('img', { name: 'Verificações falharam' }).waitFor()
      // Com etiqueta, etapas, PR e comentários, nada é cortado: a linha quebra inteira.
      assert.ok(
        await card.locator('.tags .label').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        'etiqueta cortada',
      )
      // A trilha de etapas abre com o ponteiro sobre o contador e nomeia a etapa atual.
      await card.locator('.step-ratio').hover()
      await card.locator('.step-track').getByText('Etapa 3 · Simular reentregas').waitFor()
      assert.equal(await card.locator('.step-nodes > i.done').count(), 2)
      await shot('card-track')
      await shot('checks')
      await db.query(
        `UPDATE nexo_github_events SET checks=NULL,metadata='{"draft":false,"tests":true}' WHERE "taskId"=$1`,
        [rows[0].id],
      )
      await refresh()
      await card.getByRole('img', { name: 'Testes registrados no PR' }).waitFor()
      await db.query('DELETE FROM nexo_github_events WHERE "taskId"=$1 AND ref=$2', [rows[0].id, '#7'])
      await db.query('UPDATE nexo_projects SET repo=$2 WHERE id=$1', [projectId, rows[0].repo])
      await refresh()
      await card.getByText('PR aberto').waitFor({ state: 'detached' })
      console.log('Cartão: verificações do PR e testes registrados OK')
    } finally {
      await db.end()
    }
  }
  {
    // Deep link nexo://, entregue pelo app como evento nexo-open.
    const follow = (detail) =>
      page.evaluate((d) => window.dispatchEvent(new CustomEvent('nexo-open', { detail: d })), detail)
    const dialog = page.locator('dialog[open]')
    for (const bad of ['task/ORB-8/extra', 'javascript:alert(1)', 'settings/ORB', { key: 'ORB' }])
      await follow(bad)
    await follow('project/ZZZ')
    await page.getByText('Projeto ZZZ não encontrado.').waitFor()
    assert.equal(await dialog.count(), 0)
    await follow('task/orb-08')
    await dialog.getByText('Implementar webhooks de pagamento', { exact: true }).first().waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await follow('task/ORB-999')
    await page.getByText('Tarefa do link não encontrada neste projeto.').waitFor()
    await follow('project/ORB')
    await page.locator('[data-card]').first().waitFor()
    console.log('Deep links: tarefa, projeto e formatos recusados OK')
  }
  if (process.argv.includes('--antigravity')) {
    await button('Agentes MCP').click()
    await antigravityTest(page, shot, url)
  }
  if (process.argv.includes('--full')) {
    await button('Lista').click()
    await shot('list')
    await page.setViewportSize({ width: 1024, height: 670 })
    await shot('list-small')
    await page.setViewportSize({ width: 1440, height: 900 })
    // O modo fica salvo por projeto: volte ao Kanban para os próximos passos.
    await button('Kanban').click()
    await page
      .locator('[data-card]')
      .nth(0)
      .click({ modifiers: ['Shift'] })
    await page
      .locator('[data-card]')
      .nth(1)
      .click({ modifiers: ['Shift'] })
    await page.locator('.batch-bar').waitFor()
    await shot('batch')
    await page.keyboard.press('Escape')
    await page.locator('.batch-bar').waitFor({ state: 'detached' })
    await page.keyboard.press('Meta+K')
    await page.locator('.find input').fill('api')
    await page.locator('.find [role=option]').first().waitFor()
    await shot('search')
    // O primeiro Esc limpa o campo de busca; o segundo fecha o painel.
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    // Paleta de comandos: navegar, sequência G + tecla e agir na tarefa aberta só com o teclado.
    await page.locator('dialog.palette').waitFor({ state: 'detached' })
    await page.keyboard.press('Meta+K')
    await page.locator('.find .find-group').filter({ hasText: 'Ir para' }).waitFor()
    await shot('palette')
    await page.locator('.find input').fill('metricas')
    await page.locator('.find [role=option]').filter({ hasText: 'Métricas' }).first().waitFor()
    await page.keyboard.press('Enter')
    await page.locator('.top h1').filter({ hasText: 'Métricas' }).waitFor()
    await page.locator('.top').click({ position: { x: 300, y: 8 } })
    await page.keyboard.press('g')
    await page.keyboard.press('t')
    await page.locator('.top h1').filter({ hasText: 'Tarefas' }).waitFor()
    const paletteCard = page.locator('[data-card]').filter({ hasText: 'Criar limites por plano na API' })
    await paletteCard.click()
    await page.locator('dialog[open]').first().waitFor()
    await page.keyboard.press('Meta+K')
    await page.locator('.find .find-group').filter({ hasText: 'Nesta tarefa' }).waitFor()
    await page.locator('.find input').fill('prioridade urgente')
    await page.locator('.find [role=option]').filter({ hasText: 'Prioridade urgente' }).waitFor()
    await shot('palette-task')
    await page.keyboard.press('Enter')
    await page.locator('dialog.palette').waitFor({ state: 'detached' })
    await page
      .getByText(/com prioridade urgente/)
      .first()
      .waitFor()
    await page.keyboard.press('Meta+K')
    await page.locator('.find input').fill('prioridade media')
    await page.locator('.find [role=option]').filter({ hasText: 'Prioridade média' }).waitFor()
    await page.keyboard.press('Enter')
    await page
      .getByText(/com prioridade média/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    // Busca sem resultado ensina o próximo passo em vez de só dizer que não achou.
    await page.keyboard.press('Meta+K')
    await page.keyboard.type('zzz tarefa que não existe')
    await page.locator('.find-empty').getByRole('button', { name: 'Criar tarefa com este título' }).waitFor()
    await shot('empty-search')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    // Com um cartão em foco, os comandos de tarefa valem para ele sem abrir o detalhe.
    await page.locator('[data-card]').filter({ hasText: 'Criar limites por plano na API' }).focus()
    await page.keyboard.press('Meta+K')
    await page.locator('.find .find-group').filter({ hasText: 'Nesta tarefa' }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog.palette').waitFor({ state: 'detached' })
    console.log('Paleta: navegação, sequência G T, tarefa aberta e cartão em foco OK')
    await page.locator('.find').waitFor({ state: 'detached' })
    await button('Atividade').click()
    await shot('activity')
    await button('Métricas').click()
    await shot('metrics')
    await button('Agentes MCP').click()
    await shot('mcp')
    await page.keyboard.press('Escape')
    if (process.argv.includes('--manage')) {
      await page
        .locator('nav button')
        .filter({ hasText: /^Tarefas/ })
        .click()
      await manageTest(page, shot, url, browser)
    }
    await button('Configurações').click()
    await button('Conexão').click()
    await shot('connection')
    await button('Perfil').click()
    await button('Clara').click()
    await button('Salvar').click()
    await page
      .locator('nav button')
      .filter({ hasText: /^Tarefas/ })
      .click()
    await shot('light')
    {
      // Menus translúcidos no tema claro, e opacos com "reduzir transparência".
      await page.getByRole('button', { name: 'Exibição', exact: true }).click()
      const menu = page.locator('.display-menu')
      await menu.waitFor()
      await shot('menu-light')
      assert.notEqual(await menu.evaluate((el) => getComputedStyle(el).backdropFilter), 'none')
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
      })
      assert.equal(await menu.evaluate((el) => getComputedStyle(el).backdropFilter), 'none')
      await shot('menu-light-opaque')
      await cdp.send('Emulation.setEmulatedMedia', { features: [] })
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
    }
    await button('Novo projeto').click()
    await page.getByLabel('Nome do projeto').fill('Teste de interface')
    await page.locator('dialog button.primary').click()
    await page.getByText('0 de 0 concluídas').waitFor()
    await shot('empty')
    await page.locator('.new').click()
    await page.getByLabel('Título').fill('Testar uma alteração')
    await shot('flow')
    await button('Continuar').click()
    await shot('flow2')
    await page.getByRole('button', { name: 'Responsável', exact: true }).last().click()
    await page.getByText('Criar um agente', { exact: true }).click()
    await page.getByLabel('Nome do agente').fill('Marie')
    await shot('agent')
    await button('Grokbot').click()
    await page.locator('dialog').last().getByRole('button', { name: 'Criar agente', exact: true }).click()
    await page.getByRole('dialog').getByText('Marie', { exact: true }).waitFor()
    await button('Prazo').click()
    await shot('calendar')
    await button('Hoje').click()
    await button('Continuar').click()
    await page.getByLabel('Nova etapa').fill('Conferir atribuição')
    await page.getByLabel('Nova etapa').press('Enter')
    await page.getByLabel('Próximo passo').fill('Conferir o comentário')
    await shot('flow3')
    await page.getByLabel('Nova etapa').fill('Verificar o resultado')
    await page.getByRole('dialog').getByRole('button', { name: 'Criar tarefa', exact: true }).click()
    await page.locator('.task').first().click()
    await page.getByText('Verificar o resultado', { exact: true }).waitFor()
    await page.getByRole('checkbox').first().click()
    await page.getByRole('checkbox', { checked: true }).first().waitFor()
    await button('Etapa').click()
    await shot('dropdown')
    await page.getByRole('option', { name: 'Em andamento' }).click()
    // Fatos editados no lugar confirmam com "Salvo"; o modo de abertura fica lembrado.
    await page.locator('.saved').getByText('Salvo').waitFor()
    await button('Prioridade').click()
    await page.getByRole('option', { name: 'Alta' }).click()
    await page.locator('.fact').filter({ hasText: 'Prioridade' }).getByText('Alta').waitFor()
    // O desfazer aparece dentro do diálogo aberto, não atrás dele.
    await page.locator('dialog.task-detail[open] .toast-undo').waitFor()
    // Título, descrição e etiquetas editados no lugar.
    await page.getByRole('button', { name: 'Editar título' }).click()
    await page.getByLabel('Título', { exact: true }).fill('Testar uma alteração no lugar')
    await page.keyboard.press('Enter')
    await page.locator('dialog.task-detail h1').filter({ hasText: 'Testar uma alteração no lugar' }).waitFor()
    await page.getByRole('button', { name: 'Editar descrição' }).click()
    await page.getByLabel('Descrição', { exact: true }).fill('Escrita direto no detalhe.')
    await page.keyboard.press('Meta+Enter')
    await page
      .locator('dialog.task-detail .inline-text p')
      .filter({ hasText: 'Escrita direto no detalhe.' })
      .waitFor()
    await page.getByLabel('Adicionar etiqueta').fill('Revisão')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Remover etiqueta Revisão' }).waitFor()
    await shot('detail-inline')
    await page.getByRole('button', { name: 'Remover etiqueta Revisão' }).click()
    await page.getByRole('button', { name: 'Remover etiqueta Revisão' }).waitFor({ state: 'detached' })
    for (const [name, kind] of [
      ['Diálogo central', 'dialog'],
      ['Página inteira', 'page'],
    ]) {
      await button('Modo de abertura').click()
      await button(name).click()
      await page.locator('dialog.task-detail.' + kind + '[open]').waitFor()
      await shot('detail-' + kind)
    }
    {
      const box = await page.locator('dialog.task-detail .detail').boundingBox()
      assert.ok(box && box.width <= 860 && box.x > 200, 'página inteira centraliza a coluna de leitura')
    }
    await page.keyboard.press('Escape')
    await page.locator('.task').first().click()
    await page.locator('dialog.task-detail.page[open]').waitFor()
    await button('Modo de abertura').click()
    await button('Painel lateral').click()
    await page.locator('dialog.task-detail.drawer[open]').waitFor()
    await button('Mais ações').click()
    await button('Mover para a lixeira').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog.task-detail[open]').waitFor()
    await page.getByPlaceholder('Escrever um comentário…').fill('Um comentário')
    await button('Adicionar').click()
    await page.getByText('Um comentário', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.lane').nth(1).locator('.task').waitFor()
    await page.locator('.task').dragTo(page.locator('.lane').nth(3))
    await page.getByText('1 de 1 concluídas').waitFor()
    await page.reload()
    await page.getByText('1 de 1 concluídas').waitFor()
    assert.equal(await page.locator('.app').getAttribute('data-theme'), 'light')
    const client = new Client({ name: 'nexo-ui-check', version: '1.0.0' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/mcp.cjs'],
      env: {
        NEXO_DATABASE_URL: process.env.NEXO_DATABASE_URL,
        NEXO_SSH_HOST: '',
        ORCA_AGENT_SESSION_ID: 'orca-ui-test',
      },
    })
    try {
      await client.connect(transport)
      const invoke = async (name, args) => {
        const r = await client.callTool({ name, arguments: args })
        assert(!r.isError)
        return JSON.parse(r.content[0].text)
      }
      const projects = await invoke('list_projects', {})
      const projectId = projects.find((p) => p.key === 'TES').id
      const created = await invoke('create_task', {
        projectId,
        title: 'Atualização pelo MCP',
        actor: 'Agente',
      })
      const card = page.getByText(created.title, { exact: true })
      await card.waitFor()
      await card.click()
      // Conta as animações de cartão: assumir a tarefa muda a etapa e dispara a transição.
      await page.evaluate(() => {
        const animate = Element.prototype.animate
        window.cardMoves = 0
        Element.prototype.animate = function (...args) {
          if (this.matches('[data-card]')) window.cardMoves++
          return animate.apply(this, args)
        }
      })
      await invoke('claim_next', { projectId, agent: 'Agente', clientSessionId: 'test-session-1' })
      await page.locator('.task-origin').getByText('Sessão ativa').waitFor()
      const moved = page.locator(`[data-lane="doing"] [data-card="${created.id}"]`)
      await moved.waitFor()
      assert(await page.evaluate(() => window.cardMoves > 0))
      // O cartão mostra a origem da sessão ao lado do agente.
      assert((await moved.locator('.origin').innerText()).trim())
      // O detalhe lista o percurso: agente e origem de cada sessão da tarefa.
      await page.locator('.trail li').filter({ hasText: 'Agente' }).first().waitFor()
      // Uso que a CLI grava no fim da conversa: aparece na sessão, no cartão e nas métricas.
      const [execution] = await invoke('list_sessions', { projectId, taskId: created.id })
      await invoke('record_usage', {
        sessionId: execution.id,
        clientSessionId: 'test-session-1',
        source: 'claude-code-transcript',
        models: [
          {
            model: 'claude-fable-5-2',
            inputTokens: 1200,
            outputTokens: 34000,
            cacheReadTokens: 2500000,
            cacheWriteTokens: 80000,
          },
        ],
      })
      await page.locator('.detail .tabs button').filter({ hasText: 'Sessões' }).click()
      await page.getByText('test-session-1', { exact: true }).first().waitFor()
      const runs = page.locator('.runs')
      await runs.getByText('Tokens e custo estimado').waitFor()
      assert.equal(await runs.locator('.usage-line').count(), 2)
      assert.match(await runs.locator('.usage-line').first().innerText(), /2,6\smi tokens[\s\S]*US\$ 2,67/)
      await shot('session')
      await page.keyboard.press('Escape')
      // A sessão viva aparece na faixa de agentes, com o ambiente lido do processo MCP.
      const agentsNow = page.getByRole('region', { name: 'Agentes agora' })
      await agentsNow.getByText('1 em execução').waitFor()
      const running = agentsNow.locator('li[data-state="live"]')
      await running.getByText('Agente', { exact: true }).waitFor()
      await running.getByText(/· Orca$/).waitFor()
      await running.getByText(created.title).waitFor()
      // O cartão mostra o estado do agente com sessão viva.
      const liveCard = page.locator('[data-card]').filter({ hasText: created.title })
      await liveCard.getByRole('img', { name: 'Em execução' }).waitFor()
      await shot('agents-live')
      await button('Sessões ativas').click()
      await page.locator('.session-task').first().click()
      await page.getByText('test-session-1', { exact: true }).first().waitFor()
      const info = await invoke('get_context', { projectId, agent: 'Agente' })
      assert.equal(info.current.id, created.id)
      await invoke('update_task', {
        taskId: created.id,
        version: info.current.version,
        status: 'done',
        actor: 'Agente',
        handoff: 'Teste completo',
      })
      await page.getByText('Teste completo', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByText('2 de 2 concluídas').waitFor()
      await button('Métricas').click()
      const spend = page.locator('.in-usage')
      await spend.getByText('Tokens e custo').waitFor()
      await spend.getByText('claude-fable-5-2').waitFor()
      await spend.getByText('US$ 2,67').first().waitFor()
      await spend.getByText(created.title).waitFor()
      // Execuções por agente, origem e modelo, com a cobertura de uso.
      const runsPanel = page.locator('.in-runs').filter({ hasText: 'Execuções' })
      await runsPanel.getByText('Origem').waitFor()
      await runsPanel.getByText('1 de 1 execuções informaram tokens e custo').waitFor()
      await page.locator('.in-stage-time').getByText('Tempo por etapa').waitFor()
      await runsPanel.scrollIntoViewIfNeeded()
      await shot('usage')
      await page
        .getByRole('button', { name: /^Tarefas/ })
        .first()
        .click()
      await page.getByText('2 de 2 concluídas').waitFor()
      console.log('MCP compilado, cartão, detalhe em tempo real e tokens com custo OK')
    } finally {
      await client.close()
    }
    console.log('Projeto, tarefa, edição, comentário, drag-and-drop e persistência OK')
    {
      // Troca de projeto com rede lenta: aparece a forma do quadro, sem tela vazia.
      await page.route('**/board', async (route) => {
        await new Promise((done) => setTimeout(done, 1500))
        await route.continue().catch(() => {})
      })
      // Abertura lenta: a forma da janela aparece no lugar da barra de carga.
      await page.reload()
      await page.locator('.app.boot .sk-board').waitFor()
      await shot('skeleton-boot')
      await page.locator('.app.boot').waitFor({ state: 'detached' })
      await page.locator('aside [data-project]').filter({ hasText: 'Orbit Platform' }).click()
      await page.locator('.sk-board').waitFor()
      await shot('skeleton')
      await page.unroute('**/board', { behavior: 'ignoreErrors' })
      await page.locator('.sk-board').waitFor({ state: 'detached' })
      await page.locator('.board-scroll').waitFor()
      // Barra de lote no pé do quadro, com "Selecionar todas".
      await page
        .locator('[data-card]')
        .first()
        .click({ modifiers: ['Meta'] })
      const bulk = page.locator('.batch-bar')
      await bulk.getByRole('button', { name: /^Selecionar todas/ }).click()
      await bulk.getByRole('button', { name: /^Selecionar todas/ }).waitFor({ state: 'detached' })
      const [bar, board] = [await bulk.boundingBox(), await page.locator('.board-scroll').boundingBox()]
      assert.ok(bar && board && bar.y >= board.y + board.height - 1, 'a barra de lote não cobre o quadro')
      await shot('bulk')
      await bulk.getByRole('button', { name: 'Limpar seleção' }).click()
      await bulk.waitFor({ state: 'detached' })
      await page.locator('aside [data-project]').filter({ hasText: 'Teste de interface' }).click()
      await page.getByText('2 de 2 concluídas').waitFor()
      console.log('Acabamento: esqueleto na troca de projeto, barra de lote e estados vazios OK')
    }
    if (process.argv.includes('--manage')) {
      await button('Opções do projeto').click()
      await button('Ocultar projeto').click()
      await button('Ocultos e lixeira').click()
      await button('Mostrar e abrir').click()
      await page.getByText('2 de 2 concluídas').waitFor()
      await button('Opções do projeto').click()
      await button('Excluir projeto').click()
      await button('Mover para a lixeira').click()
      await button('Ocultos e lixeira').click()
      await button('Restaurar').click()
      await page.getByText('2 de 2 concluídas').waitFor()
      console.log('Ocultar, reabrir e restaurar projeto OK')
    }
    await page.keyboard.press('Meta+,')
    await page.locator('input[type=file]').setInputFiles('build/check/board.png')
    await page.locator('.profile img').waitFor()
    await page.getByLabel('Nome no histórico').fill('Teste local')
    await button('Salvar').click()
    await page.locator('.user img').waitFor()
    await page.reload()
    await page.locator('.user img[alt="Teste local"]').waitFor()
    // Disconnect only this test's PostgreSQL listener. The UI must alert and recover by itself.
    const uri = new URL(process.env.NEXO_TEST_DATABASE_URL)
    assert.equal(uri.searchParams.get('host') + '/home', process.env.NEXO_HOME)
    const pgClient = new pg.Client({ connectionString: uri.href })
    await pgClient.connect()
    try {
      await page.locator('.live:not(.disconnected)').waitFor()
      const lost = await pgClient.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='nexo' AND datname=current_database() AND query='LISTEN nexo_change'",
      )
      assert.equal(lost.rowCount, 1)
      await page.getByRole('alert').getByText('Ver conexão').waitFor()
      await page.locator('.live:not(.disconnected)').waitFor()
      console.log('Foto, perfil, aviso offline e reconexão OK')
    } finally {
      await pgClient.end()
    }
  }
  if (process.argv.includes('--workspace')) await workspaceTest(page, shot)
  if (process.argv.includes('--drafts')) await draftsTest(page, shot, url)
  if (process.argv.includes('--attention')) await attentionTest(page, shot, url)
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  server.kill('SIGTERM')
}
