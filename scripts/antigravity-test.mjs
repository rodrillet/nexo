import { strict as assert } from 'node:assert'

// Use o projeto de demonstração apenas no PostgreSQL temporário da suíte.
export async function antigravityTest(page, shot, url) {
  const panel = page.getByRole('dialog', { name: 'Conectar agentes por MCP' })
  // Itens de menu de contexto têm role=menuitem; os demais, role=button.
  const button = (name, root = panel) =>
    root
      .getByRole('button', { name, exact: true })
      .or(root.getByRole('menuitem', { name, exact: true }))
      .or(root.getByRole('tab', { name, exact: true }))
      .or(root.getByRole('menuitemradio', { name, exact: true }))
  const init = await (await page.request.post(url + 'init', { data: {} })).json()
  const cli = init.config.mcpServers.nexo
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
  await button('Antigravity CLI').click()
  await page.setViewportSize({ width: 780, height: 560 })
  await shot('antigravity-small')
  const icons = panel.locator('.avatar.antigravity img')
  assert.equal(await icons.count(), 2)
  assert.ok(await icons.evaluateAll((list) => list.every((i) => i.complete && i.naturalWidth > 0)))
  assert.ok(await panel.locator('.flow-fields').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Continuar').click()
  const expected = 'agy mcp add --type stdio nexo -- ' + [cli.command, ...cli.args].map(quote).join(' ')
  assert.equal(await panel.locator('pre').textContent(), expected)
  await button('Copiar comando').waitFor()
  await shot('antigravity-cli')
  await button('Voltar').click()
  await button('Antigravity IDE').click()
  await button('Continuar').click()
  assert.deepEqual(JSON.parse(await panel.locator('pre').textContent()), init.config)
  await button('Copiar JSON').waitFor()
  await page.setViewportSize({ width: 1440, height: 900 })
  await shot('antigravity-ide')
  await button('Continuar').click()
  await button('Novo agente').click()
  const form = page.getByRole('dialog', { name: 'Novo agente' })
  assert.equal(await button('Antigravity', form).getAttribute('aria-pressed'), 'true')
  await form.getByLabel('Nome do agente').fill('Aurora')
  await shot('antigravity-agent')
  await button('Criar agente', form).click()
  await panel.getByText(/Use o nome de agente Aurora/).waitFor()
  await button('Copiar instrução').waitFor()
  const board = await (await page.request.post(url + 'board', { data: {} })).json()
  assert.equal(board.agents.find((a) => a.name === 'Aurora')?.provider, 'Antigravity')
  await button('Concluir').click()
  await page.locator('[data-agent="Aurora"] .avatar.antigravity img').waitFor()
  console.log('Antigravity CLI, IDE, ícones, agente e instrução do projeto verificados.')
}
