import assert from 'node:assert/strict'
import test from 'node:test'
import { citedTasks, commands, commitUrl } from '../server/cli.js'

test('nexo link monta a URL do commit só com SHA válido', () => {
  assert.equal(commitUrl('rodrillet/nexo', '55A887D\n'), 'https://github.com/rodrillet/nexo/commit/55a887d')
  assert.equal(commitUrl('a/b', 'a'.repeat(40)), 'https://github.com/a/b/commit/' + 'a'.repeat(40))
  for (const bad of ['', 'abc', 'HEAD', '55a887d; rm -rf', 'g'.repeat(40), 'a'.repeat(41)])
    assert.throws(() => commitUrl('a/b', bad), /Commit inválido/, bad)
  assert.ok(commands.includes('link'))
})
test('nexo link acha a tarefa citada na mensagem do commit', () => {
  assert.deepEqual(citedTasks('feat(x): algo (NEX-104)\n\nCloses nex-007 e NEX-104', 'NEX'), [104, 7])
  assert.deepEqual(citedTasks('ANNEX-12, NEX-0, NEX-12345678901, XNEX-3', 'NEX'), [])
  assert.deepEqual(citedTasks('sem chave', 'NEX'), [])
})
