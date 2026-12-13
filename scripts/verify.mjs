// Read-only functional checks of the installed stdio integration.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
const app = process.argv.slice(2).find((x) => !x.startsWith('--')) || join(homedir(), 'Applications/Nexo.app')
const client = new Client({ name: 'nexo-diagnostics', version: '0.3.0' })
const transport = new StdioClientTransport({
  command: join(app, 'Contents/MacOS/node'),
  args: [join(app, 'Contents/Resources/mcp.cjs')],
})
const start = Date.now()
try {
  await client.connect(transport)
  const version = client.getServerVersion()?.version
  assert.equal(version, '0.3.0')
  console.log('MCP', version, 'pronto em', Date.now() - start, 'ms')
  const { tools } = await client.listTools()
  assert.equal(tools.length, 34)
  console.log(tools.length, 'ferramentas')
  if (process.argv.includes('--http')) {
    const url = new URL('http://127.0.0.1:' + (process.env.NEXO_MCP_PORT || 47831) + '/mcp')
    assert.equal((await fetch(url, { method: 'POST' })).status, 401)
    const token = readFileSync(
      join(process.env.NEXO_HOME || join(homedir(), 'Library/Application Support/Nexo'), 'mcp-token'),
      'utf8',
    ).trim()
    const http = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: 'Bearer ' + token } },
    })
    const local = new Client({ name: 'nexo-diagnostics', version: '0.3.0' })
    try {
      await local.connect(http)
      assert.equal(local.getServerVersion()?.version, version)
      assert.deepEqual(
        (await local.listTools()).tools.map((t) => t.name),
        tools.map((t) => t.name),
      )
      const r = await local.callTool({ name: 'list_projects', arguments: {} })
      assert.ok(!r.isError)
      console.log('MCP HTTP autenticado. Sem chave, acesso negado.')
    } finally {
      await http.terminateSession().catch(() => {})
      await local.close()
    }
  }
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const projects = await call('list_projects')
  console.log('Projetos no PostgreSQL', projects.length)
  if (projects[0]) {
    const projectId = projects[0].id
    const ctx = await call('get_context', { projectId, agent: 'Codex' })
    assert.equal(ctx.project.id, projectId)
    const stats = await call('metrics', { projectId })
    const tasks = await call('list_tasks', { projectId })
    assert.equal(tasks.length, stats.total)
    console.log('Consistência das métricas e do contexto validada para', tasks.length, 'tarefas.')
  }
  const status = await call('github_status')
  console.log('GitHub autenticado', status.connected)
  if (status.connected && process.argv.includes('--repos')) {
    console.log('Repositórios visíveis', (await call('github_repos')).length)
  }
} finally {
  await client.close()
}
