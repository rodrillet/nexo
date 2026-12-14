import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export async function workspaceTest(page, shot) {
  const home = process.env.NEXO_HOME
  assert.match(home, /^\/tmp\/nexo-tests\.[A-Za-z0-9]{8}\/home$/)
  const env = {
    HOME: realpathSync(home),
    NEXO_HOME: home,
    NEXO_DATABASE_URL: process.env.NEXO_DATABASE_URL,
    NEXO_SSH_HOST: '',
    NEXO_DISABLE_GITHUB: '1',
  }
  const button = (name, locator = page) =>
    locator
      .getByRole('button', { name, exact: true })
      .or(locator.getByRole('menuitem', { name, exact: true }))
      .or(locator.getByRole('tab', { name, exact: true }))
      .or(locator.getByRole('menuitemradio', { name, exact: true }))
      .first()
  const esc = () => page.keyboard.press('Escape')
  const clients = []
  const problems = []
  page.on('response', async (r) => {
    if (r.status() >= 400) {
      const op = new URL(r.url()).pathname.split('/').at(-1)
      problems.push([op, r.status()])
      console.log('Falha', op, r.status(), (await r.json()).message)
    }
  })
  async function connect(name) {
    const client = new Client({ name, version: '1.0.0' })
    clients.push(client)
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.cjs'], env }))
    return async (tool, args = {}) => {
      const r = await client.callTool({ name: tool, arguments: args })
      if (r.isError) throw Error(r.content[0].text)
      return JSON.parse(r.content[0].text)
    }
  }
  try {
    const codex = await connect('Codex CLI'),
      claude = await connect('Claude Code')
    const p = await codex('create_project', { key: 'LAB', name: 'Laboratório' })
    const projectId = p.id,
      ref = { projectId }
    const side = page.locator('[data-project="' + projectId + '"]'),
      ctx = page.locator('.ctx')
    const dialogs = page.locator('dialog[open]')
    await side.click({ button: 'right' })
    await ctx.getByText('Laboratório').waitFor()
    await shot('side-menu')
    await page.keyboard.press('End')
    assert.equal(await ctx.locator(':focus').textContent(), 'Excluir projeto')
    await page.keyboard.press('Enter')
    await dialogs.getByText('Laboratório', { exact: true }).waitFor()
    await esc()
    await side.focus()
    await page.keyboard.press('Shift+F10')
    await button('Arquivar projeto', ctx).click()
    await button('Arquivar projeto', dialogs).click()
    await side.waitFor({ state: 'detached' })
    assert.equal((await codex('list_projects')).find((x) => x.id === p.id).archived, true)
    await button('Ocultos e lixeira').click()
    await button('Desarquivar').click()
    await page.locator('[data-project="' + projectId + '"].current').waitFor()
    await page.locator('.lane-head').first().click({ button: 'right' })
    await button('Adicionar nesta etapa', ctx).click()
    await page.getByLabel('Título', { exact: true }).first().waitFor()
    await esc()
    await page.locator('.toolbar').click({ button: 'right' })
    await button('Atualizar dados', ctx).click()
    console.log('Menu de projeto inativo, teclado, arquivo, restauração e menu de etapa OK')
    for (const [name, provider] of [
      ['Vega', 'Codex'],
      ['Lua', 'Claude'],
    ])
      await codex('create_agent', { ...ref, name, provider })
    const { id: taskId } = await codex('create_task', {
      ...ref,
      title: 'Revisar a sincronização de eventos',
      actor: 'Vega',
      assignee: 'Vega',
      model: 'modelo-teste-1',
      clientSessionId: 'sessao-de-origem',
    })
    const first = await codex('claim_next', { ...ref, agent: 'Vega', model: 'modelo-teste-1', compact: true })
    assert.equal(first.id, taskId)
    const args = { agent: 'Vega', taskId }
    await codex('handoff_task', {
      ...args,
      toAgent: 'Lua',
      handoff: 'Importação validada. Conferir se a atualização duplica comentários.',
      version: first.version,
      compact: true,
    })
    const card = page.locator('[data-card="' + taskId + '"]')
    await card.locator('.pending-transfer').waitFor()
    await card.click()
    await button('Copiar instrução de aceite').waitFor()
    await shot('waiting')
    const brief = await claude('get_brief', { ...ref, agent: 'Lua' })
    assert.equal(brief.nextAction, 'accept_handoff')
    const b = await claude('accept_handoff', {
      taskId,
      agent: 'Lua',
      model: 'modelo-teste-2',
      version: brief.task.version,
      clientSessionId: 'sessao-de-revisao',
    })
    await claude('handoff_task', {
      taskId,
      version: b.version,
      agent: 'Lua',
      toAgent: 'Vega',
      handoff: 'Comentários preservados sem duplicatas. Pode integrar.',
    })
    const follow = await codex('get_brief', { ...ref, ...args })
    const accepted = await codex('accept_handoff', {
      ...args,
      version: follow.task.version,
      model: 'modelo-teste-3',
    })
    await button('Transferir').waitFor()
    await button('Histórico').click()
    await button('Transferências').click()
    const trail = page.locator('.audit-trail')
    await trail.getByText('Devolveu', { exact: true }).waitFor()
    await trail
      .getByText(/modelo-teste-3/)
      .first()
      .waitFor()
    assert.equal(await trail.locator('.audit-event').count(), 4)
    await shot('audit-transfers')
    await page.setViewportSize({ width: 780, height: 560 })
    await shot('audit-small')
    assert.ok(await trail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Transferir').click()
    await button('Copiar pedido de transferência').waitFor()
    await esc()
    await codex('release_session', args)
    await page.getByText('Ver sessões', { exact: true }).waitFor()
    await button('Transferir').click()
    await page.getByLabel('Contexto para a próxima sessão').fill('Conferir entrega final.')
    await button('Devolver para Lua').click()
    await button('Copiar instrução de aceite').waitFor()
    const final = await claude('get_brief', { ...ref, agent: 'Lua' })
    assert.ok(final.task.version > accepted.version)
    await esc()
    console.log(
      'Dois clientes stdio, aceite, devolução, três modelos declarados e auditoria em tempo real OK',
    )
    assert.equal((await codex('system_health')).postgres.online, true)
    await assert.rejects(codex('manage_access', { ...ref, operation: 'list' }), /Administração/)
    await button('Opções do projeto').click()
    await button('Configurações do projeto').click()
    await button('Agentes').click()
    const admin = page.getByRole('switch', { name: 'Administração via MCP' })
    await admin.click()
    await page.getByRole('switch', { name: 'Administração via MCP', checked: true }).waitFor()
    await esc()
    const proposal = await codex('manage_access', {
      ...ref,
      operation: 'invite',
      name: 'Revisora',
      role: 'viewer',
      days: 7,
    })
    assert.equal(proposal.pending, true)
    assert.equal(proposal.token, undefined)
    assert.deepEqual(await codex('manage_access', { ...ref, operation: 'list' }), [])
    const other = (await codex('list_projects')).find((x) => x.id !== p.id)
    await assert.rejects(codex('manage_access', { projectId: other.id, operation: 'list' }), /Administração/)
    await button('Compartilhar projeto').click()
    await button('Preencher').click()
    await button('Gerar convite privado').click()
    await button('Copiar chave').waitFor()
    const [member] = await codex('manage_access', { ...ref, operation: 'list' })
    assert.equal(member.name, 'Revisora')
    assert.equal(member.hash, undefined)
    await assert.rejects(codex('manage_access', { ...ref, operation: 'revoke', id: member.id }))
    await codex('manage_access', { ...ref, operation: 'revoke', id: member.id, confirm: true })
    assert.equal((await codex('manage_access', { ...ref, operation: 'audit' }))[0].operation, 'revoke')
    await esc()
    const repo = join(realpathSync(home), 'Portal')
    mkdirSync(join(repo, '.next', 'cache'), { recursive: true })
    writeFileSync(join(repo, '.next', 'cache', 'teste.dat'), Buffer.alloc(128000, 1))
    writeFileSync(join(repo, 'README.md'), 'Portal')
    const git = (...args) =>
      execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: repo,
        env: { HOME: home, PATH: '/usr/bin:/bin' },
      })
    git('init', '-q', '-b', 'main')
    git('add', 'README.md')
    git('-c', 'user.name=Teste', '-c', 'user.email=teste@example.invalid', 'commit', '-qm', 'Base')
    await button('Espaço no Mac').click()
    await page.getByLabel('Caminho do repositório').fill(repo)
    await button('Analisar pasta').click()
    await button('Nova worktree').click()
    await page.getByLabel('Nova branch').fill('revisao')
    await button('Criar worktree').click()
    await page.locator('.disk-items').getByText('revisao', { exact: true }).waitFor()
    const inventory = await codex('storage_inventory', ref)
    const item = inventory.items.find((x) => x.kind === 'cache')
    const tree = inventory.items.find((x) => x.name === 'revisao')
    assert.ok(tree && item)
    assert.equal(item.path, undefined)
    await codex('storage_suggest', {
      ...ref,
      id: item.id,
      agent: 'Vega',
      reason: 'Build encerrado. O cache pode ser gerado novamente.',
    })
    await page
      .locator('.disk .tabs button')
      .filter({ hasText: /Sugestões\s*1/ })
      .click()
    await page.getByText(/Build encerrado/).waitFor()
    await shot('storage-suggestions')
    await page.setViewportSize({ width: 780, height: 560 })
    await page.locator('.disk-items .danger').click()
    await dialogs.last().getByText('Mover cache para a Lixeira?').waitFor()
    await shot('storage-clean')
    await button('Cancelar', dialogs.last()).click()
    assert.ok(existsSync(join(repo, '.next/cache/teste.dat')))
    await page.locator('.disk-items .danger').click()
    await button('Mover cache para a Lixeira', dialogs.last()).click()
    await page.getByText('Cache movido para a Lixeira.').waitFor()
    assert.ok(readdirSync(join(home, '.Trash')).some((n) => n.startsWith('Nexo-')))
    await page.locator('.disk .tabs button').first().click()
    await page.locator('.disk-items .danger').click()
    await button('Remover worktree', dialogs.last()).click()
    await page.getByText('Worktree removida. Branch preservada.').waitFor()
    git('rev-parse', '--verify', 'refs/heads/revisao')
    await esc()
    await page.setViewportSize({ width: 1440, height: 900 })
    assert.deepEqual(problems, [])
    console.log(
      'Administração por projeto, convite privado, inventário, sugestão, prévia e limpeza segura OK',
    )
  } catch (e) {
    await shot('workspace-error')
    throw e
  } finally {
    await Promise.all(clients.map((c) => c.close()))
  }
}
