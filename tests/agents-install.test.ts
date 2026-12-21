import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { installAgents, instructions, withBlock } from '../server/agents-install.js'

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
