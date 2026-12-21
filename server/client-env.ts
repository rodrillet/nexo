type Env = Record<string, string | undefined>

/**
 * Lê do ambiente do processo stdio o ID da conversa e onde o agente roda.
 * Claude Code repassa o próprio ambiente ao servidor MCP. O Codex CLI filtra
 * quase tudo, então lá estes valores só chegam se a configuração os repassar.
 */
export function detectClient(env: Env): { externalId?: string; environment?: string } {
  const value = (name: string) => env[name]?.trim() || undefined
  const externalId =
    value('NEXO_CLIENT_SESSION_ID') ?? value('CODEX_THREAD_ID') ?? value('CLAUDE_CODE_SESSION_ID')
  return { externalId: externalId?.slice(0, 256), environment: environmentOf(env, value) }
}

function environmentOf(env: Env, value: (name: string) => string | undefined) {
  const declared = value('NEXO_ENVIRONMENT')
  if (declared) return declared.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64) || undefined
  // ORCA_AGENT_SESSION_ID identifica o worker no Orca; aqui é só sinal de ambiente.
  if (value('ORCA_AGENT_SESSION_ID') || env.__CFBundleIdentifier === 'com.stablyai.orca') return 'Orca'
  // Não confirmado em execução: T3CODE_THREAD_ID aparece no pacote do T3 Code
  // 0.1.16, mas falta verificar se a variável chega ao processo MCP.
  if (value('T3CODE_THREAD_ID')) return 'T3 Code'
  if (value('CLAUDE_CODE_ENTRYPOINT') === 'claude-desktop') return 'Claude Desktop'
  // Terminal integrado do Cursor. Não confirmado em execução neste Mac.
  if (value('CURSOR_TRACE_ID')) return 'Cursor'
  if (value('TERM_PROGRAM')) return 'Terminal'
  return undefined
}

/**
 * App de origem pelo nome que o cliente MCP declara em `initialize`.
 * Só nomes que identificam o app; `claude-code` e `codex-mcp-client` rodam em
 * vários lugares e dependem do ambiente.
 */
export function appOf(client: string): string | undefined {
  const name = client.toLowerCase()
  if (name.includes('cursor')) return 'Cursor'
  if (name.includes('chatgpt') || name.includes('openai-mcp')) return 'ChatGPT'
  if (name === 'claude-ai' || /claude[ ._-]?desktop/.test(name)) return 'Claude Desktop'
  if (/(^|[ ._-])(antigravity|agy)($|[ ._-])/.test(name)) return 'Antigravity'
  if (/t3[ ._-]?code/.test(name)) return 'T3 Code'
  if (name.includes('orca')) return 'Orca'
  return undefined
}

/** Origem da sessão: o ambiente específico vale mais; "Terminal" cede ao app do cliente. */
export function originOf(client: string, environment?: string) {
  return environment && environment !== 'Terminal' ? environment : (appOf(client) ?? environment)
}
