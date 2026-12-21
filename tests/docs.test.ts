import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { canUseTool } from '../server/access.js'
import { actions } from '../server/actions.js'

const read = (file: string) => readFileSync(file, 'utf8')
const names = (cell: string) => [...cell.matchAll(/`([a-z_]+)`/g)].map((m) => m[1])

test('documentação acompanha o registro de ferramentas e a versão', () => {
  const all = Object.keys(actions) as (keyof typeof actions)[]
  const guest = all.filter((name) => canUseTool('agent', name))
  const personal = all.filter((name) => !guest.includes(name))

  const readme = read('README.md')
  const section = readme.split('### Ferramentas MCP')[1].split('\n### ')[0]
  assert.ok(section.includes(`**${all.length} ferramentas**`))
  assert.ok(section.includes(`as **${guest.length}** indicadas`))
  const rows = section.split('\n').filter((line) => /^\| (?!Finalidade|---)/.test(line))
  const column = (index: number) => rows.flatMap((row) => names(row.split('|')[index])).sort()
  assert.deepEqual(column(2), [...guest].sort())
  assert.deepEqual(column(3), [...personal].sort())

  const counts = `${all.length} ferramentas`
  assert.ok(read('docs/ARQUITETURA.md').includes(`oferece ${counts}`))
  assert.ok(read('docs/ARQUITETURA.md').includes(`apenas as ${guest.length} ferramentas do papel`))
  assert.ok(read('CONTRIBUTING.md').includes(`${all.length} ferramentas pessoais e ${guest.length} para`))
  assert.ok(read('docs/RECURSOS.md').includes(`registra ${counts} no perfil pessoal e ${guest.length} para`))
  assert.ok(read('scripts/verify.mjs').includes(`assert.equal(tools.length, ${all.length})`))

  const { version } = JSON.parse(read('package.json')) as { version: string }
  // Instalação: os links e o SHA-256 publicados são os do instalador desta versão.
  const installer = read('scripts/install.sh')
  assert.ok(installer.includes(`\nversion=${version}\n`))
  const sum = createHash('sha256').update(installer).digest('hex')
  for (const doc of [readme, read('docs/INSTALACAO.md')]) {
    assert.ok(doc.includes(`releases/download/v${version}/install.sh`))
    assert.ok(doc.includes(`echo '${sum}  install.sh' | shasum -a 256 -c -`))
    assert.equal(/releases\/(?:download|tag)\/v(?!\d+\.\d+\.\d+)/.test(doc), false)
    for (const [, linked] of doc.matchAll(/releases\/(?:download|tag)\/v(\d+\.\d+\.\d+)/g))
      assert.equal(linked, version)
  }
  assert.ok(readme.includes(`Nexo-${version}-arm64.zip.sha256`))
  assert.ok(read('docs/RECURSOS.md').startsWith(`# Nexo ${version} · `))
  assert.ok(readme.includes(`## Novidades da versão ${version}\n`))
})
