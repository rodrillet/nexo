// Gera o inventário de contratos do GitHub.com sem usar credenciais ou chamar as rotas catalogadas.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const revision = '0c949b6ae5e662b4f8bbb697f0a73bb543e400fc'
const source = 'https://raw.githubusercontent.com/github/rest-api-description/' + revision
const root = fileURLToPath(new URL('.', import.meta.url))
const operations = new Map(
  Object.entries({
    'users/get-authenticated': 'Conta',
    'repos/list-for-authenticated-user': 'Seleção do repositório',
    'repos/get': 'Monitor',
    'repos/list-commits': 'Monitor e eventos',
    'repos/get-commit': 'Vínculo manual',
    'repos/get-combined-status-for-ref': 'Monitor e detalhe de PR',
    'repos/list-releases': 'Monitor',
    'actions/list-workflow-runs-for-repo': 'Monitor',
    'checks/list-for-ref': 'Monitor e detalhe de PR',
    'issues/list-for-repo': 'Monitor, eventos e importação',
    'issues/get': 'Vínculo manual e conferência antes de publicar',
    'issues/list-comments-for-repo': 'Eventos e importação',
    'issues/get-comment': 'Vínculo manual',
    'issues/list-milestones': 'Monitor',
    'issues/create': 'Publicação de tarefa',
    'issues/update': 'Publicação de tarefa',
    'issues/create-comment': 'Publicação de comentário',
    'pulls/list': 'Eventos',
    'pulls/get': 'Detalhe de PR e vínculo manual',
    'pulls/list-reviews': 'Detalhe de PR',
    'pulls/list-review-comments-for-repo': 'Eventos',
    'pulls/get-review-comment': 'Vínculo manual',
  }),
)
async function readVersion(date) {
  const file = date + '.json'
  let doc
  if (process.argv[2]) doc = JSON.parse(await readFile(join(process.argv[2], file), 'utf8'))
  else {
    const res = await fetch(source + '/descriptions/api.github.com/api.github.com.' + file)
    if (!res.ok) throw Error('Falha ao obter OpenAPI ' + date)
    doc = await res.json()
  }
  const rows = new Map()
  for (const [path, verbs] of Object.entries(doc.paths)) {
    for (const [verb, op] of Object.entries(verbs)) {
      if (!op.operationId) continue
      const id = op.operationId
      assert(!rows.has(id), id)
      rows.set(id, {
        id,
        category: op.tags?.[0] || id.split('/')[0],
        method: verb.toUpperCase(),
        path,
        docs: op.externalDocs?.url,
      })
    }
  }
  assert(rows.size > 500)
  return rows
}
const before = await readVersion('2022-11-28')
const current = await readVersion('2026-03-10')
for (const id of operations.keys()) assert(before.has(id), 'Confira a rota ' + id)
const csv = (fields) => fields.map((x) => '"' + String(x || '').replaceAll('"', '""') + '"').join(',')
const lines = [
  csv([
    'Grupo',
    'Operação',
    'Método',
    'Caminho em 2026-03-10',
    'Caminho em 2022-11-28',
    'Uso no Nexo 0.3',
    'Documentação oficial',
  ]),
]
const ids = [...new Set([...before.keys(), ...current.keys()])].sort()
for (const id of ids) {
  const op = current.get(id) || before.get(id)
  lines.push(
    csv([
      op.category,
      id,
      op.method,
      current.get(id)?.path,
      before.get(id)?.path,
      operations.get(id) || 'Fora da integração',
      op.docs,
    ]),
  )
}
await writeFile(join(root, 'github-rest.csv'), lines.join('\n') + '\n')
console.log({
  cliente: before.size,
  atual: current.size,
  comuns: ids.filter((id) => before.has(id) && current.has(id)).length,
  grupos: new Set([...current.values()].map((x) => x.category)).size,
  inventario: ids.length,
  usadas: operations.size,
  usadasDisponiveisHoje: [...operations.keys()].filter((id) => current.has(id)).length,
})
