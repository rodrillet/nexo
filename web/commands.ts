/**
 * Registro de comandos da paleta (⌘K) e a lista única de atalhos do app.
 * A ideia de um registro declarado com grupos e sequências de teclas vem das
 * paletas do t3code, do Plane e do Linear; a implementação é do Nexo.
 */
export type Command = {
  id: string
  /** Seção em que o comando aparece na paleta. */
  group: string
  name: string
  /** Atalho mostrado à direita, quando existe. */
  keys?: string
  /** Sinônimos para a busca. */
  words?: string
  run: () => void
}

/** Atalhos do teclado: a paleta e a folha de atalhos leem daqui. */
export const shortcuts: [name: string, keys: string][] = [
  ['Paleta de comandos e busca', '⌘ K'],
  ['Ir para Tarefas', 'G T'],
  ['Ir para Atividade', 'G A'],
  ['Ir para Métricas', 'G M'],
  ['Ir para Memória', 'G N'],
  ['Minhas tarefas', 'G I ou ⌘ ⇧ F'],
  ['Caixa de entrada', 'G E'],
  ['Tarefas, atividade e métricas', '⌘ 1 · 2 · 3'],
  ['Nova tarefa', '⌘ N ou C'],
  ['Novo projeto', '⌘ ⇧ N'],
  ['Salvar tarefa', '⌘ Enter'],
  ['Filtrar o quadro', '/'],
  ['Andar entre cartões', 'J K ou setas'],
  ['Atribuir, prioridade e etapa do cartão', 'A · P · E'],
  ['Prazo e etiqueta do cartão', 'D · L'],
  ['Selecionar o cartão', 'X ou ⇧ X'],
  ['Cartão ao topo ou ao fim da coluna', '⌥ ⇧ ↑ ↓'],
  ['Alternar entre áreas da janela', 'F6'],
  ['Selecionar várias tarefas', '⌘ ou ⇧ + clique'],
  ['Ocultos e lixeira', '⌘ ⇧ L'],
  ['Agentes MCP', '⌘ ⇧ M'],
  ['Recolher barra lateral', '⌘ B'],
  ['Configurações', '⌘ ,'],
  ['Desfazer a última mudança (5 s)', '⌘ Z'],
  ['Fechar painel', 'Esc'],
  ['Ocultar janela', '⌘ W'],
]
/** Atalho de um item da folha, para a paleta mostrar o mesmo texto. */
export const keysOf = (name: string) => shortcuts.find((s) => s[0] === name)?.[1]

/** Segunda tecla das sequências iniciadas por G. */
export const sequences = {
  t: 'Tarefas',
  a: 'Atividade',
  m: 'Métricas',
  n: 'Memória',
  i: 'Minhas tarefas',
  e: 'Caixa de entrada',
} as const

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Comandos que contêm todas as palavras da busca, sem diferenciar acento nem caixa. */
export function matchCommands<T extends Pick<Command, 'group' | 'name' | 'words'>>(list: T[], query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter((c) => {
    const text = plain(c.group + ' ' + c.name + ' ' + (c.words ?? ''))
    return words.every((w) => text.includes(w))
  })
}
