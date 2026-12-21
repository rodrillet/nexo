import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  codexEnvVars,
  installAgents,
  instructions,
  withBlock,
  withEnvVars,
} from '../server/agents-install.js'

test('o bloco de instrução entra uma vez e preserva o texto do usuário', () => {
  const mine = '# Minhas regras\n- responder curto\n'
  const once = withBlock(mine)
  assert.ok(once.startsWith(mine.trimEnd()))
  assert.equal(withBlock(once), once)
  const old = once.replace('Use sempre o MCP', 'Versão antiga')
  assert.equal(withBlock(old), once)
  // Sob um orquestrador, a regra do coordenador vence o "use sempre" do bloco.
  const worker = instructions.split('\n').find((line) => line.includes('Worker despachado'))!
  assert.match(worker, /coordenador prevalece.*`claim_next`/)
  assert.equal(withBlock(once.replace(worker + '\n', '')), once)
})

test('instala em cada cliente presente, uma vez, sem tocar nos ausentes', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-agents-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.cursor'))
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# Preferências\n')
  // Claude Code falso: guarda o registro e o devolve em "mcp get".
  const state = join(home, 'claude-state')
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/bash\nif [ "$2" = get ]; then cat "${state}" 2>/dev/null; exit 0; fi\nif [ "$2" = add ]; then echo "nexo $*" > "${state}"; fi\necho "$*" >> "${state}.log"\n`,
  )
  chmodSync(join(bin, 'claude'), 0o755)
  const server = { command: '/app/node', args: ['/app/mcp.cjs'] }
  const first = await installAgents(server, { home, path: bin + ':/usr/bin:/bin' })
  const by = (name: string) => first.find((r) => r.client === name)!
  assert.equal(by('Claude Code').mcp, 'installed')
  assert.equal(by('Codex').mcp, 'missing')
  assert.equal(by('Cursor').mcp, 'installed')
  assert.equal(by('Cursor').instructions, null)
  assert.match(
    readFileSync(join(state + '.log'), 'utf8'),
    /mcp add --scope user nexo -- \/app\/node \/app\/mcp.cjs/,
  )
  const rules = readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8')
  assert.ok(rules.startsWith('# Preferências'))
  assert.ok(rules.includes(instructions))
  assert.deepEqual(
    JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers.nexo,
    server,
  )

  const second = await installAgents(server, { home, path: bin + ':/usr/bin:/bin' })
  assert.deepEqual(
    second.filter((r) => r.mcp !== 'missing').map((r) => [r.client, r.mcp]),
    [
      ['Claude Code', 'current'],
      ['Cursor', 'current'],
    ],
  )
  assert.match(second[0].instructions!, /current$/)
})

test('env_vars entra só na tabela nexo do Codex e preserva o resto do config.toml', () => {
  const list = codexEnvVars.map((name) => JSON.stringify(name)).join(', ')
  const before = [
    'model = "gpt"',
    '',
    '[mcp_servers.outro]',
    'command = "x"',
    'env_vars = ["TOKEN"]',
    '',
    '[mcp_servers.nexo]',
    'command = "/app/node"',
    'args = ["/app/mcp.cjs"]',
    '# comentário de outra ferramenta',
    '',
    '[mcp_servers.nexo.env]',
    'NEXO_MODEL = "gpt"',
    '',
  ].join('\n')
  const after = withEnvVars(before)
  assert.equal(
    after,
    before.replace('args = ["/app/mcp.cjs"]', 'args = ["/app/mcp.cjs"]\nenv_vars = [' + list + ']'),
  )
  assert.equal(withEnvVars(after), after)
  assert.ok(!codexEnvVars.includes('CLAUDE_CODE_SESSION_ID'))
  // Nomes que a pessoa já liberou continuam; os que faltam entram.
  const mine = '[mcp_servers.nexo]\ncommand = "n"\nenv_vars = ["MEU", "ORCA_AGENT_SESSION_ID"]'
  assert.match(withEnvVars(mine), /env_vars = \["MEU", "ORCA_AGENT_SESSION_ID", "CODEX_THREAD_ID", /)
  // Lista em várias linhas, forma com source e arquivo sem a entrada nexo ficam intocados.
  for (const untouched of [
    '[mcp_servers.nexo]\nenv_vars = [\n  "A",\n]',
    '[mcp_servers.nexo]\nenv_vars = [{ name = "A", source = "remote" }]',
    '[mcp_servers.outro]\ncommand = "x"',
    '',
  ])
    assert.equal(withEnvVars(untouched), untouched)
  assert.equal(
    withEnvVars('[mcp_servers.nexo]\nargs = [\n  "/app/mcp.cjs",\n]\n'),
    '[mcp_servers.nexo]\nargs = [\n  "/app/mcp.cjs",\n]\nenv_vars = [' + list + ']\n',
  )
})

test('instalar no Codex libera as variáveis de sessão e não repete na segunda vez', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-codex-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.codex'))
  const config = join(home, '.codex', 'config.toml')
  writeFileSync(config, 'model = "gpt"\n', { mode: 0o600 })
  // Codex falso: "mcp add" grava a tabela como o CLI real; "mcp get" a devolve.
  writeFileSync(
    join(bin, 'codex'),
    `#!/bin/bash\nif [ "$2" = get ]; then grep -A3 'mcp_servers.nexo' "${config}"; exit 0; fi\nif [ "$2" = add ]; then printf '\\n[mcp_servers.nexo]\\ncommand = "%s"\\nargs = ["%s"]\\n' "$5" "$6" >> "${config}"; fi\n`,
  )
  chmodSync(join(bin, 'codex'), 0o755)
  const server = { command: '/app/node', args: ['/app/mcp.cjs'] }
  const env = { home, path: bin + ':/usr/bin:/bin' }
  const codex = async () => (await installAgents(server, env)).find((r) => r.client === 'Codex')!
  assert.equal((await codex()).mcp, 'installed')
  const written = readFileSync(config, 'utf8')
  assert.ok(written.startsWith('model = "gpt"\n'))
  assert.match(written, /args = \["\/app\/mcp.cjs"\]\nenv_vars = \["CODEX_THREAD_ID", .*"T3CODE_THREAD_ID"/)
  assert.equal((await codex()).mcp, 'current')
  assert.equal(readFileSync(config, 'utf8'), written)
  // Entrada antiga, registrada antes desta versão: só falta liberar as variáveis.
  writeFileSync(config, written.replace(/^env_vars.*\n/m, ''))
  assert.equal((await codex()).mcp, 'installed')
  assert.equal(readFileSync(config, 'utf8'), written)
})
