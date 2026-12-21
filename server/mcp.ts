import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { database, home } from './connection.js'
import { createMcpServer } from './mcp-tools.js'
import { installAgents, removeAgents } from './agents-install.js'
import { commands, main } from './cli.js'
import { detectClient } from './client-env.js'
import { asksProject, bound, boundRecord } from './conversation.js'
import { join } from 'node:path'

/**
 * `mcp.cjs install`: registra o Nexo em todos os agentes deste Mac e sai.
 * `mcp.cjs uninstall` desfaz o registro, os hooks e o bloco de instrução.
 */
async function install(remove = false) {
  const labels = {
    installed: 'instalado',
    current: remove ? 'nada a remover' : 'já configurado',
    missing: 'não encontrado',
    failed: 'falhou',
    removed: 'removido',
  }
  const results = remove
    ? await removeAgents()
    : await installAgents({ command: process.execPath, args: [join(__dirname, 'mcp.cjs')] })
  for (const r of results)
    console.log(
      [
        r.client.padEnd(16),
        labels[r.mcp],
        r.instructions && '· instrução ' + r.instructions,
        r.hooks && '· hooks ' + r.hooks,
        r.detail && '· ' + r.detail,
      ]
        .filter(Boolean)
        .join(' '),
    )
  process.exit(results.some((r) => r.mcp === 'failed') ? 1 : 0)
}

async function start() {
  // Tool discovery must not wait for an SSH handshake or hold an unused connection.
  let connection: ReturnType<typeof database> | undefined
  function connect() {
    connection ??= database().catch((error) => {
      connection = undefined
      throw error
    })
    return connection
  }
  const { externalId, environment } = detectClient(process.env)
  const { server, dispose } = createMcpServer(
    connect,
    externalId,
    undefined,
    undefined,
    process.env.NEXO_MODEL?.trim() || undefined,
    environment,
    // O que o hook da conversa gravou vale mais que o ambiente de quando o processo nasceu.
    process.env.NEXO_CLIENT_SESSION_ID?.trim() ? undefined : () => bound(home),
    () => boundRecord(home),
    () => asksProject(home),
  )
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await dispose()
    if (connection) await connection.then((db) => db.close()).catch(() => {})
    process.exit(0)
  }
  process.stdin.once('end', stop)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  server.server.onclose = stop
  await server.connect(new StdioServerTransport())
}
if (process.argv[2] === 'install' || process.argv[2] === 'uninstall')
  void install(process.argv[2] === 'uninstall')
else if ((commands as readonly string[]).includes(process.argv[2])) void main(process.argv.slice(2))
else
  start().catch(() => {
    console.error('Nexo MCP não iniciou. Verifique config.env, SSH e PostgreSQL.')
    process.exit(1)
  })
