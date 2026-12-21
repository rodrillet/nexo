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
  if (value('TERM_PROGRAM')) return 'Terminal'
  return undefined
}
