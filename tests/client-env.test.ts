import assert from 'node:assert/strict'
import test from 'node:test'
import { appOf, detectClient, originOf } from '../server/client-env.js'

test('ID da sessão segue a ordem NEXO, Codex, Claude Code', () => {
  const all = { NEXO_CLIENT_SESSION_ID: ' nexo ', CODEX_THREAD_ID: 'codex', CLAUDE_CODE_SESSION_ID: 'claude' }
  assert.equal(detectClient(all).externalId, 'nexo')
  assert.equal(detectClient({ ...all, NEXO_CLIENT_SESSION_ID: ' ' }).externalId, 'codex')
  assert.equal(detectClient({ CLAUDE_CODE_SESSION_ID: 'claude' }).externalId, 'claude')
  // O ID do worker no Orca indica o ambiente e nunca vira o ID da conversa.
  assert.deepEqual(detectClient({ ORCA_AGENT_SESSION_ID: 'worker' }), {
    externalId: undefined,
    environment: 'Orca',
  })
  assert.deepEqual(detectClient({}), { externalId: undefined, environment: undefined })
})

test('ambiente da sessão', () => {
  const cases: [Record<string, string>, string | undefined][] = [
    [{ ORCA_AGENT_SESSION_ID: 'worker', TERM_PROGRAM: 'ghostty' }, 'Orca'],
    [{ __CFBundleIdentifier: 'com.stablyai.orca', CLAUDE_CODE_ENTRYPOINT: 'orca' }, 'Orca'],
    // Não confirmado em execução: a variável vem da leitura do pacote do T3 Code.
    [{ T3CODE_THREAD_ID: 'thread', TERM_PROGRAM: 'ghostty' }, 'T3 Code'],
    [{ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'Claude Desktop'],
    [{ TERM_PROGRAM: 'Apple_Terminal' }, 'Terminal'],
    [{ CLAUDE_CODE_ENTRYPOINT: 'cli' }, undefined],
    [{ NEXO_ENVIRONMENT: ' Servidor de CI ', ORCA_AGENT_SESSION_ID: 'worker' }, 'Servidor de CI'],
    [{ NEXO_ENVIRONMENT: 'x'.repeat(80) }, 'x'.repeat(64)],
  ]
  for (const [env, expected] of cases) assert.equal(detectClient(env).environment, expected)
})

test('o nome do cliente MCP identifica o app de origem', () => {
  const cases: [string, string | undefined][] = [
    ['cursor-vscode', 'Cursor'],
    ['Cursor', 'Cursor'],
    ['openai-mcp', 'ChatGPT'],
    ['ChatGPT', 'ChatGPT'],
    ['claude-ai', 'Claude Desktop'],
    ['antigravity-client', 'Antigravity'],
    ['t3-code', 'T3 Code'],
    // Rodam em vários apps: só o ambiente ou o próprio agente dizem a origem.
    ['claude-code', undefined],
    ['codex-mcp-client', undefined],
    ['gemini-cli-mcp-client', undefined],
  ]
  for (const [name, expected] of cases) assert.equal(appOf(name), expected, name)
  assert.equal(detectClient({ CURSOR_TRACE_ID: 'x', TERM_PROGRAM: 'vscode' }).environment, 'Cursor')
  // O ambiente específico vale mais que o nome; "Terminal" cede ao app.
  assert.equal(originOf('claude-code', 'Orca'), 'Orca')
  assert.equal(originOf('cursor-vscode', 'Terminal'), 'Cursor')
  assert.equal(originOf('claude-code', 'Terminal'), 'Terminal')
  assert.equal(originOf('codex-mcp-client', undefined), undefined)
})
