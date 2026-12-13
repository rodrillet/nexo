import { strict as assert } from 'node:assert'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'dotenv'
import { build } from 'esbuild'
import pg from 'pg'
import { chromium } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const { HOME, NEXO_HOME, NEXO_TEST_PORT, PATH } = process.env
assert.match(HOME, /^\/tmp\/nexo-native\.[a-zA-Z0-9]{8}$/)
assert.equal(NEXO_HOME, join(HOME, 'config'))
const out = join(HOME, 'public')
const dir = join(HOME, '.local/share/nexo-postgres')
const cfg = join(NEXO_HOME, 'config.env')
const stop = () => execFileSync('/bin/bash', [join(out, 'install-db.sh'), '--stop-native'])
const { DATABASE_URL, NEXO_LOCAL } = parse(readFileSync(cfg))
assert.equal(NEXO_LOCAL, 'native')
const url = new URL(DATABASE_URL)
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.port, NEXO_TEST_PORT)
for (const file of [cfg, join(dir, 'pgpass')]) assert.equal(statSync(file).mode & 0o777, 0o600)
assert.equal(statSync(dir).mode & 0o777, 0o700)
const c = new pg.Client({ connectionString: DATABASE_URL })
await c.connect()
try {
  const {
    rows: [row],
  } = await c.query(
    "SELECT current_user='nexo_app' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AS valid FROM pg_roles WHERE rolname=current_user",
  )
  assert.equal(row.valid, true)
  const {
    rows: [settings],
  } = await c.query(
    "SELECT current_setting('listen_addresses') AS host, current_setting('password_encryption') AS encryption",
  )
  assert.deepEqual(settings, { host: '127.0.0.1', encryption: 'scram-sha-256' })
  assert.match(readFileSync(join(dir, 'data/postgresql.conf'), 'utf8'), /^unix_socket_directories = ''$/m)
  await c.query('CREATE TABLE native_probe (n int); INSERT INTO native_probe VALUES (42)')
} finally {
  await c.end()
}
const env = {
  HOME,
  NEXO_HOME,
  PATH,
  NEXO_MCP_PORT: '0',
  NEXO_DISABLE_GITHUB: '1',
  GH_CONFIG_DIR: join(HOME, 'gh'),
  LANG: 'en_US.UTF-8',
}
const ui = process.argv.includes('--ui')
const plugins = [
  {
    name: 'temporary-port',
    setup(build) {
      build.onLoad({ filter: /\/(connection\.ts|setup\.tsx)$/ }, ({ path }) => ({
        contents: readFileSync(path, 'utf8').replaceAll('55437', NEXO_TEST_PORT),
        loader: path.endsWith('tsx') ? 'tsx' : 'ts',
      }))
    },
  },
]
await build({
  entryPoints: ui ? ['server/mcp.ts', 'server/server.ts'] : ['server/mcp.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['pg-native'],
  outdir: HOME,
  outExtension: { '.js': '.cjs' },
  plugins,
})
stop()
const mcp = new Client({ name: 'native-test', version: '1' })
try {
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(HOME, 'mcp.cjs')],
      env,
    }),
  )
  const result = await mcp.callTool({ name: 'list_projects', arguments: {} })
  assert.ok(!result.isError)
} finally {
  await mcp.close()
}
const probe = new pg.Client({ connectionString: DATABASE_URL })
await probe.connect()
try {
  assert.equal((await probe.query('SELECT n FROM native_probe')).rows[0].n, 42)
} finally {
  await probe.end()
}
console.log('PostgreSQL local, privilégios, retomada concorrente e MCP stdio verificados.')
if (ui) {
  await build({
    entryPoints: ['web/app.tsx'],
    bundle: true,
    outdir: out,
    target: 'chrome116',
    external: ['*.woff2'],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins,
  })
  copyFileSync('web/index.html', join(out, 'index.html'))
  copyFileSync('macos/mark.svg', join(out, 'mark.svg'))
  for (const family of ['geist', 'geist-mono'])
    copyFileSync(
      'node_modules/@fontsource-variable/' + family + '/files/' + family + '-latin-wght-normal.woff2',
      join(out, family + '.woff2'),
    )
  const home = join(HOME, 'ui')
  const browser = await chromium.launch({ channel: 'chrome', headless: true, env })
  try {
    for (const first of [true, false]) {
      stop()
      const proc = spawn(process.execPath, [join(HOME, 'server.cjs')], {
        env: { ...env, NEXO_HOME: home },
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      const closed = once(proc, 'exit')
      try {
        const [line] = await once(proc.stdout, 'data', { signal: AbortSignal.timeout(15000) })
        const url = line
          .toString()
          .trim()
          .match(/^NEXO_URL=(http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+\/)$/)?.[1]
        assert.ok(url)
        const page = await browser.newPage({ viewport: { width: 780, height: 560 }, locale: 'pt-BR' })
        page.setDefaultTimeout(15000)
        await page.goto(url)
        if (first) {
          await page.getByRole('button', { name: /Neste Mac/ }).click()
          const choose = (name) => page.getByRole('button', { name, exact: true })
          const toggle = page.getByRole('switch', { name: 'Instalar PostgreSQL se necessário' })
          assert.equal(await toggle.getAttribute('aria-checked'), 'false')
          await toggle.click()
          await choose('Docker').click()
          assert.equal(await toggle.count(), 0)
          await choose('Nativo').click()
          assert.equal(await toggle.getAttribute('aria-checked'), 'false')
          assert.equal(
            await page.locator('form.setup-form').evaluate((e) => e.scrollWidth <= e.clientWidth),
            true,
          )
          await page.locator('input[name="name"]').fill('Banco de testes')
          await choose('Instalar e conectar').click()
        }
        await page.getByRole('heading', { name: 'Crie seu primeiro projeto' }).waitFor()
        const profile = parse(readFileSync(join(home, 'config.env')))
        assert.equal(profile.NEXO_LOCAL, 'native')
        assert.equal(profile.NEXO_PROFILE, 'Banco de testes')
        assert.ok(profile.DATABASE_URL === DATABASE_URL)
        await page.close()
      } finally {
        proc.kill('SIGTERM')
        const force = setTimeout(() => proc.kill('SIGKILL'), 6000).unref()
        await closed
        clearTimeout(force)
      }
    }
  } finally {
    await browser.close()
  }
  console.log('Assistente local, persistência do perfil e retomada do app verificados.')
}
