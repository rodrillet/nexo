import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  codexEnvVars,
  hookCommand,
  installAgents,
  installHooks,
  instructions,
  removeAgents,
  removeHooks,
  withBlock,
  withEnvVars,
  withHooks,
  withoutBlock,
  withServer,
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

test('instalar no Codex põe os hooks no fim de hooks.json, sem mexer nos aprovados', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-codex-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(bin, 'codex'), '#!/bin/bash\nexit 0\n')
  chmodSync(join(bin, 'codex'), 0o755)
  const file = join(home, '.codex', 'hooks.json')
  // Como o Codex grava: timeout em texto e a aprovação ligada à posição de cada hook.
  const mine = {
    hooks: {
      SessionStart: [
        { hooks: [{ type: 'command', command: '/bin/proxy' }] },
        { hooks: [{ type: 'command', command: '/bin/orca', timeout: '10', statusMessage: 'Orca' }] },
      ],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/bin/guarda', timeout: '5' }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: '/bin/proxy' }] }],
    },
  }
  const original = JSON.stringify(mine, null, 2) + '\n'
  writeFileSync(file, original)
  const server = { command: '/app/node', args: ['/app/mcp.cjs'] }
  const env = { home, path: bin + ':/usr/bin:/bin' }
  const codex = async () => (await installAgents(server, env)).find((r) => r.client === 'Codex')!

  const first = await codex()
  assert.equal(first.hooks, file + ' · updated')
  assert.match(first.detail!, /aprove os hooks do Nexo no Codex com \/hooks/)
  const command = "'/app/node' '/app/mcp.cjs' 'hook' '--client' 'codex' # nexo-hooks"
  assert.equal(hookCommand(server, 'codex'), command)
  const after = JSON.parse(readFileSync(file, 'utf8')).hooks
  assert.deepEqual(after.SessionStart, [
    ...mine.hooks.SessionStart,
    { hooks: [{ type: 'command', command, timeout: 10 }] },
  ])
  assert.deepEqual(after.SessionEnd, [
    ...mine.hooks.SessionEnd,
    { hooks: [{ type: 'command', command, timeout: 3 }] },
  ])
  assert.deepEqual(after.PreToolUse, mine.hooks.PreToolUse)

  const second = await codex()
  assert.equal(second.hooks, file + ' · current')
  assert.equal(second.detail, undefined)
  assert.equal(removeHooks(file), 'updated')
  assert.equal(readFileSync(file, 'utf8'), original)
})

test('hooks do Nexo entram uma vez em settings.json e saem sem levar os do usuário', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = join(home, '.claude', 'settings.json')
  const command = hookCommand({ command: '/Apps do João/node', args: ['/app/mcp.cjs'] })
  assert.equal(command, "'/Apps do João/node' '/app/mcp.cjs' 'hook' # nexo-hooks")

  // Sem arquivo: remover não cria nada; instalar cria só o necessário.
  assert.equal(removeHooks(file), 'current')
  assert.equal(installHooks(file, command), 'updated')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command, timeout: 10 }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command, timeout: 3 }] }],
    },
  })
  assert.equal(removeHooks(file), 'updated')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {})

  const mine = {
    env: { EDITOR: 'vim' },
    hooks: {
      SessionStart: [
        { matcher: 'startup', hooks: [{ type: 'command', command: '/bin/meu-inicio' }] },
        { hooks: [{ type: 'command', command: '/bin/outro', timeout: 3 }] },
      ],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/bin/guarda' }] }],
      Stop: [{ hooks: [{ type: 'command', command: '/bin/fim' }] }],
    },
    statusLine: { type: 'command', command: '/bin/linha' },
  }
  const original = JSON.stringify(mine, null, 4) + '\n'
  writeFileSync(file, original)
  chmodSync(file, 0o640)
  assert.equal(installHooks(file, command), 'updated')
  const text = readFileSync(file, 'utf8')
  const after = JSON.parse(text)
  assert.match(text, /^\{\n {4}"env"/)
  assert.equal(statSync(file).mode & 0o777, 0o640)
  assert.deepEqual(Object.keys(after), ['env', 'hooks', 'statusLine'])
  assert.deepEqual(Object.keys(after.hooks), ['SessionStart', 'PreToolUse', 'Stop', 'SessionEnd'])
  assert.deepEqual(after.hooks.SessionStart.slice(0, 2), mine.hooks.SessionStart)
  assert.deepEqual(after.hooks.SessionStart[2], { hooks: [{ type: 'command', command, timeout: 10 }] })
  assert.deepEqual(after.hooks.PreToolUse, mine.hooks.PreToolUse)
  assert.deepEqual(after.hooks.Stop, mine.hooks.Stop)

  // De novo não repete; app em outro caminho troca o comando em vez de somar.
  assert.equal(installHooks(file, command), 'current')
  assert.equal(readFileSync(file, 'utf8'), text)
  const moved = hookCommand({ command: '/novo/node', args: ['/novo/mcp.cjs'] })
  assert.equal(installHooks(file, moved), 'updated')
  const again = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(again.hooks.SessionStart.length, 3)
  assert.equal(again.hooks.SessionStart[2].hooks[0].command, moved)
  assert.equal(again.hooks.SessionEnd.length, 1)

  // Remover devolve o arquivo do usuário, byte a byte.
  assert.equal(removeHooks(file), 'updated')
  assert.equal(readFileSync(file, 'utf8'), original)
  assert.equal(removeHooks(file), 'current')

  // Hook do Nexo dentro de um grupo do usuário: só ele sai.
  const shared = withHooks(
    JSON.stringify({
      hooks: {
        SessionEnd: [
          {
            hooks: [
              { type: 'command', command: '/bin/meu' },
              { type: 'command', command },
            ],
          },
        ],
      },
    }),
  )
  assert.deepEqual(JSON.parse(shared).hooks.SessionEnd, [
    { hooks: [{ type: 'command', command: '/bin/meu' }] },
  ])

  // Arquivo que não dá para ler com segurança fica como está.
  for (const broken of ['{ "hooks": ', '[]', '{"hooks": []}', '{"hooks": {"Stop": {}}}']) {
    writeFileSync(file, broken)
    assert.throws(() => installHooks(file, command))
    assert.throws(() => removeHooks(file))
    assert.equal(readFileSync(file, 'utf8'), broken)
  }
})

test('instalar no Claude Code grava os hooks e segue mesmo com settings.json quebrado', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-agents-hooks-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(bin, 'claude'), '#!/bin/bash\nexit 0\n')
  chmodSync(join(bin, 'claude'), 0o755)
  const file = join(home, '.claude', 'settings.json')
  const kept = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/bin/fim' }] }] } }
  writeFileSync(file, JSON.stringify(kept, null, 2) + '\n')
  const server = { command: '/app/node', args: ['/app/mcp.cjs'] }
  const env = { home, path: bin + ':/usr/bin:/bin' }
  const claude = async () => (await installAgents(server, env)).find((r) => r.client === 'Claude Code')!

  assert.equal((await claude()).hooks, file + ' · updated')
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(settings.hooks.Stop, kept.hooks.Stop)
  assert.equal(
    settings.hooks.SessionStart[0].hooks[0].command,
    "'/app/node' '/app/mcp.cjs' 'hook' # nexo-hooks",
  )
  assert.equal((await claude()).hooks, file + ' · current')

  writeFileSync(file, '{ quebrado')
  const failed = await claude()
  assert.equal(failed.hooks, file + ' · failed')
  assert.match(failed.detail!, /^hooks: /)
  assert.match(failed.instructions!, /CLAUDE\.md/)
  assert.equal(readFileSync(file, 'utf8'), '{ quebrado')
})

test('Claude Desktop e Antigravity IDE recebem o servidor sem perder a configuração', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-desktop-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { home, path: '/usr/bin:/bin' }
  const server = { command: '/app/node', args: ['/app/mcp.cjs'] }
  const by = (list: Awaited<ReturnType<typeof installAgents>>, name: string) =>
    list.find((r) => r.client === name)!

  // Sem os apps, nada é criado.
  const absent = await installAgents(server, env)
  assert.equal(by(absent, 'Claude Desktop').mcp, 'missing')
  assert.equal(by(absent, 'Antigravity IDE').mcp, 'missing')
  assert.ok(!existsSync(join(home, 'Library')))
  assert.ok(!existsSync(join(home, '.gemini')))

  const desktopDir = join(home, 'Library', 'Application Support', 'Claude')
  const desktop = join(desktopDir, 'claude_desktop_config.json')
  mkdirSync(desktopDir, { recursive: true })
  const prefs = { coworkUserFilesPath: '/Users/x/Claude', preferences: { sidebarMode: 'chat', n: 1.5 } }
  // Como o app grava: sem quebra de linha no fim.
  const desktopBefore = JSON.stringify(prefs, null, 2)
  writeFileSync(desktop, desktopBefore)
  chmodSync(desktop, 0o600)
  const ideDir = join(home, '.gemini', 'config')
  const ide = join(ideDir, 'mcp_config.json')
  mkdirSync(ideDir, { recursive: true })
  // Entrada antiga, de outro caminho, que a pessoa deixou desativada.
  const ideBefore = {
    mcpServers: {
      outro: { command: 'npx', args: ['-y', 'x'], env: { A: '1' } },
      nexo: { args: ['/velho/mcp.cjs'], command: '/velho/node', disabled: true },
    },
  }
  writeFileSync(ide, JSON.stringify(ideBefore, null, 4) + '\n')

  const first = await installAgents(server, env)
  assert.equal(by(first, 'Claude Desktop').mcp, 'installed')
  assert.match(by(first, 'Claude Desktop').detail!, /feche e abra o Claude Desktop/)
  assert.equal(by(first, 'Claude Desktop').instructions, null)
  assert.equal(by(first, 'Antigravity IDE').mcp, 'installed')
  assert.deepEqual(JSON.parse(readFileSync(desktop, 'utf8')), { ...prefs, mcpServers: { nexo: server } })
  assert.equal(statSync(desktop).mode & 0o777, 0o600)
  const ideText = readFileSync(ide, 'utf8')
  assert.match(ideText, /^\{\n {4}"mcpServers"/)
  assert.deepEqual(JSON.parse(ideText).mcpServers, {
    outro: ideBefore.mcpServers.outro,
    nexo: { args: server.args, command: server.command, disabled: true },
  })

  const second = await installAgents(server, env)
  assert.equal(by(second, 'Claude Desktop').mcp, 'current')
  assert.equal(by(second, 'Claude Desktop').detail, undefined)
  assert.equal(by(second, 'Antigravity IDE').mcp, 'current')
  assert.equal(readFileSync(ide, 'utf8'), ideText)

  // Arquivo quebrado fica intocado e não derruba os outros clientes.
  writeFileSync(ide, '{ "mcpServers": ')
  const broken = await installAgents(server, env)
  assert.equal(by(broken, 'Antigravity IDE').mcp, 'failed')
  assert.equal(by(broken, 'Claude Desktop').mcp, 'current')
  assert.equal(readFileSync(ide, 'utf8'), '{ "mcpServers": ')
  writeFileSync(ide, ideText)

  const removed = await removeAgents(env)
  assert.equal(by(removed, 'Claude Desktop').mcp, 'removed')
  assert.equal(by(removed, 'Antigravity IDE').mcp, 'removed')
  assert.equal(by(removed, 'Cursor').mcp, 'missing')
  assert.equal(readFileSync(desktop, 'utf8'), desktopBefore)
  assert.deepEqual(JSON.parse(readFileSync(ide, 'utf8')), {
    mcpServers: { outro: ideBefore.mcpServers.outro },
  })
  assert.equal(by(await removeAgents(env), 'Claude Desktop').mcp, 'current')

  for (const bad of ['[]', '{"mcpServers": []}', '"x"']) assert.throws(() => withServer(bad, server))
  assert.equal(withServer('', server), JSON.stringify({ mcpServers: { nexo: server } }, null, 2) + '\n')
})

test('desinstalar tira registro, hooks e instrução do Claude Code e preserva o resto', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nexo-uninstall-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)
  mkdirSync(join(home, '.claude'))
  const state = join(home, 'claude-state')
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/bash\nif [ "$2" = get ]; then cat "${state}" 2>/dev/null; exit 0; fi\nif [ "$2" = add ]; then echo "nexo $*" > "${state}"; fi\nif [ "$2" = remove ]; then rm -f "${state}"; fi\n`,
  )
  chmodSync(join(bin, 'claude'), 0o755)
  const rules = join(home, '.claude', 'CLAUDE.md')
  writeFileSync(rules, '# Preferências\n\nResponda curto.\n')
  const settings = join(home, '.claude', 'settings.json')
  const kept = JSON.stringify(
    { hooks: { Stop: [{ hooks: [{ type: 'command', command: '/bin/fim' }] }] } },
    null,
    2,
  )
  writeFileSync(settings, kept + '\n')
  const env = { home, path: bin + ':/usr/bin:/bin' }
  await installAgents({ command: '/app/node', args: ['/app/mcp.cjs'] }, env)
  assert.ok(readFileSync(rules, 'utf8').includes(instructions))

  const claude = (await removeAgents(env)).find((r) => r.client === 'Claude Code')!
  assert.equal(claude.mcp, 'removed')
  assert.equal(claude.hooks, settings + ' · updated')
  assert.equal(claude.instructions, rules + ' · updated')
  assert.ok(!existsSync(state))
  assert.equal(readFileSync(rules, 'utf8'), '# Preferências\n\nResponda curto.\n')
  assert.equal(readFileSync(settings, 'utf8'), kept + '\n')
  const again = (await removeAgents(env)).find((r) => r.client === 'Claude Code')!
  assert.deepEqual(
    [again.mcp, again.hooks, again.instructions],
    ['current', settings + ' · current', rules + ' · current'],
  )

  assert.equal(withoutBlock(instructions + '\n'), '')
  assert.equal(withoutBlock('a\n\n' + instructions + '\n\nb\n'), 'a\n\nb\n')
  assert.equal(withoutBlock('sem bloco\n'), 'sem bloco\n')
})
