import assert from 'node:assert/strict'
import test from 'node:test'
import { keysOf, matchCommands, shortcuts } from '../web/commands.js'

const list = [
  { group: 'Ir para', name: 'Métricas' },
  { group: 'Nesta tarefa', name: 'Atribuir a Íris', words: 'responsável agente' },
  { group: 'Nesta tarefa', name: 'Mover para Em revisão' },
]

test('Paleta filtra por todas as palavras, sem acento nem caixa', () => {
  assert.deepEqual(
    matchCommands(list, 'METRICAS').map((c) => c.name),
    ['Métricas'],
  )
  assert.deepEqual(
    matchCommands(list, 'iris atribuir').map((c) => c.name),
    ['Atribuir a Íris'],
  )
  assert.deepEqual(
    matchCommands(list, 'agente').map((c) => c.name),
    ['Atribuir a Íris'],
  )
  assert.equal(matchCommands(list, 'tarefa revisao').length, 1)
  assert.equal(matchCommands(list, 'nada disso').length, 0)
  assert.equal(matchCommands(list, '  ').length, 3)
})

test('Folha de atalhos não repete nomes e serve à paleta', () => {
  assert.equal(new Set(shortcuts.map((s) => s[0])).size, shortcuts.length)
  assert.equal(keysOf('Ir para Métricas'), 'G M')
  assert.equal(keysOf('Inexistente'), undefined)
})
