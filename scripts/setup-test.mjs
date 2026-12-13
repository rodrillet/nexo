import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'dotenv'
import { chromium } from 'playwright-core'

const { HOME, NEXO_HOME } = process.env
if (!/^\/tmp\/nexo-docker\.[a-zA-Z0-9]{8}$/.test(HOME) || NEXO_HOME !== join(HOME, 'ui'))
  throw new Error('Execute npm run test:installer com um contêiner descartável.')
assert.deepEqual(readdirSync(NEXO_HOME), [])
const saved = join(NEXO_HOME, 'config.env')
// Keep the real GitHub CLI and macOS Keychain out of this clean installation.
const env = {
  HOME,
  NEXO_HOME,
  NEXO_MCP_PORT: '0',
  NEXO_DISABLE_GITHUB: '1',
  PATH: '/usr/bin:/bin',
  GH_CONFIG_DIR: join(HOME, 'gh'),
  LANG: 'en_US.UTF-8',
}
let stage = 'leitura da configuração temporária'
let browser
const project = 'Primeiro projeto local'

async function withApp(check) {
  const proc = spawn(process.execPath, ['dist/server.cjs'], {
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const closed = once(proc, 'exit')
  let page
  try {
    const [line] = await once(proc.stdout, 'data', { signal: AbortSignal.timeout(15000) })
    const url = line
      .toString()
      .trim()
      .match(/^NEXO_URL=(http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+\/)$/)?.[1]
    assert.ok(url)
    // Use a new context on every launch so browser storage cannot mask a missing save.
    page = await browser.newPage({ viewport: { width: 1180, height: 810 }, locale: 'pt-BR' })
    page.setDefaultTimeout(16000)
    let errors = 0
    page.on('pageerror', () => errors++)
    await page.goto(url)
    await check(page)
    assert.equal(errors, 0)
  } finally {
    await page?.close().catch(() => {})
    proc.kill('SIGTERM')
    const force = setTimeout(() => proc.kill('SIGKILL'), 6000).unref()
    await closed
    clearTimeout(force)
  }
}

try {
  const source = new URL(parse(readFileSync(join(HOME, 'config/config.env'))).DATABASE_URL)
  assert.ok(
    source.protocol === 'postgresql:' && source.hostname === '127.0.0.1' && source.port && source.password,
  )
  stage = 'abertura do navegador'
  browser = await chromium.launch({ channel: 'chrome', headless: true, env })
  stage = 'primeira abertura sem perfil'
  await withApp(async (page) => {
    await page.getByRole('heading', { name: 'Configure seu Nexo' }).waitFor()
    assert.ok(!existsSync(saved))
    stage = 'instalação privada por padrão e validação de domínio HTTPS'
    await page.setViewportSize({ width: 780, height: 560 })
    await page.getByRole('button', { name: /Nova VPS/ }).click()
    const publish = page.getByRole('switch', { name: 'Publicar com domínio e HTTPS' })
    const bootstrap = page.getByRole('switch', { name: 'Instalar Docker se necessário' })
    assert.equal(await publish.getAttribute('aria-checked'), 'false')
    assert.equal(await bootstrap.getAttribute('aria-checked'), 'false')
    const domain = page.locator('input[name="domain"]')
    assert.equal(await domain.count(), 0)
    await publish.click()
    for (const sample of ['https://example.org', '127.0.0.1', 'nexo.example.org:443', 'nexo.example.org/']) {
      await domain.fill(sample)
      assert.equal(await domain.evaluate((e) => e.validity.valid), false)
    }
    await domain.fill('nexo-teste.example.org')
    assert.equal(await domain.evaluate((e) => e.validity.valid), true)
    assert.equal(await page.locator('form.setup-form').evaluate((e) => e.scrollWidth <= e.clientWidth), true)
    await page.getByRole('button', { name: 'Voltar', exact: true }).click()
    assert.ok(!existsSync(saved))
    await page.setViewportSize({ width: 1180, height: 810 })
    stage = 'conexão manual por PostgreSQL'
    await page.getByRole('button', { name: /PostgreSQL ou VPN/ }).click()
    const form = page.locator('form.setup-form')
    const fill = (name, value) => form.locator('input[name="' + name + '"]').fill(value)
    await fill('name', 'Banco local')
    await fill('host', source.hostname)
    await fill('port', source.port)
    await fill('db', decodeURIComponent(source.pathname.slice(1)))
    await fill('user', decodeURIComponent(source.username))
    const tls = form.getByRole('switch', { name: 'Verificar certificado TLS' })
    assert.equal(await tls.getAttribute('aria-checked'), 'true')
    await tls.click()
    const test = form.getByRole('button', { name: 'Testar', exact: true })
    stage = 'recusa de credencial inválida sem gravar arquivo'
    await fill('password', 'credencial-de-teste-invalida')
    await test.click()
    await form.getByText(/Falha ao conectar/).waitFor()
    assert.ok(!existsSync(saved))
    stage = 'teste da conexão sem salvar'
    await fill('password', decodeURIComponent(source.password))
    await test.click()
    await form.getByText(/Banco verificado/).waitFor()
    assert.ok(!existsSync(saved))
    stage = 'gravação e abertura do primeiro projeto sem a ponte nativa'
    await form.getByRole('button', { name: 'Conectar', exact: true }).click()
    await page.getByRole('heading', { name: 'Crie seu primeiro projeto' }).waitFor()
    assert.equal(statSync(saved).mode & 0o777, 0o600)
    assert.equal(parse(readFileSync(saved)).NEXO_PROFILE, 'Banco local')
    stage = 'criação de projeto'
    await page.getByRole('main').getByRole('button', { name: 'Novo projeto', exact: true }).click()
    await page.getByLabel('Nome do projeto').fill(project)
    await page.getByRole('dialog').getByRole('button', { name: 'Criar projeto', exact: true }).click()
    await page.getByText('0 de 0 concluídas').waitFor()
  })
  stage = 'persistência da conexão e projeto após reiniciar o servidor'
  await withApp(async (page) => {
    await page.getByText(project, { exact: true }).first().waitFor()
    await page.getByText('0 de 0 concluídas').waitFor()
    await page.getByText('Ao vivo', { exact: true }).waitFor()
    assert.equal(await page.locator('.onboarding').count(), 0)
    await page.getByRole('button', { name: 'Configurações', exact: true }).first().click()
    await page.getByRole('button', { name: 'Conexão', exact: true }).click()
    await page.getByText('Banco local', { exact: true }).waitFor()
    await page.getByText('Em uso', { exact: true }).waitFor()
  })
  console.log('Instalação limpa, conexão pela interface e persistência após reinício verificadas.')
} catch {
  // Browser diagnostics may echo field contents. Report only the failing step.
  console.error('Teste de instalação falhou na etapa de ' + stage + '.')
  process.exitCode = 1
} finally {
  await browser?.close()
}
