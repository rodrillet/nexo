import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { database } from './connection.js'
import { createMcpServer } from './mcp-tools.js'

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
  const externalId = process.env.NEXO_CLIENT_SESSION_ID?.trim() || process.env.CODEX_THREAD_ID?.trim()
  const { server, dispose } = createMcpServer(
    connect,
    externalId,
    undefined,
    undefined,
    process.env.NEXO_MODEL?.trim() || undefined,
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
start().catch(() => {
  console.error('Nexo MCP não iniciou. Verifique config.env, SSH e PostgreSQL.')
  process.exit(1)
})
