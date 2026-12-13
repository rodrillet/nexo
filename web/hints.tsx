import { useEffect } from 'react'
const help: Record<string, string> = {
  Buscar: 'Localizar título, código, responsável ou descrição · ⌘ K',
  'Opções do projeto': 'Editar, bloquear, ocultar, excluir e personalizar o quadro',
  Responsável: 'Mostrar tarefas de uma pessoa ou agente',
  Ordenar: 'Ordenar a visualização. A fila manual define a ordem no MCP.',
  'Atalhos do teclado': 'Consultar atalhos, incluindo ⌘ N para criar e ⌘ Enter para salvar',
  'Sessões ativas': 'Abrir uma tarefa em execução e consultar a sessão do agente',
  'Escolher projeto': 'Mudar o projeto aberto. O Nexo lembra a última escolha.',
}
export function Hints() {
  useEffect(() => {
    let timer = 0,
      tip: HTMLElement | undefined,
      el: HTMLElement | undefined,
      original = ''
    const hide = () => {
      clearTimeout(timer)
      tip?.remove()
      tip = undefined
      if (original && el && !el.title) el.title = original
      original = ''
      el = undefined
    }
    function show(e: Event) {
      const item = (e.target as Element)?.closest<HTMLElement>('[data-hint],[title],button[aria-label]')
      if (item && item === el) return
      hide()
      if (!item) return
      const text = item.dataset.hint || item.title || help[item.getAttribute('aria-label') || '']
      if (!text) return
      el = item
      original = item.title
      if (original) item.removeAttribute('title')
      timer = window.setTimeout(() => {
        if (!item.isConnected) return
        tip = document.createElement('div')
        tip.className = 'nexo-tooltip'
        tip.role = 'tooltip'
        tip.textContent = help[text] || text
        const parent = item.closest('dialog') || document.querySelector('.app')
        parent?.appendChild(tip)
        const r = item.getBoundingClientRect(),
          box = tip.getBoundingClientRect()
        tip.style.left =
          Math.max(8, Math.min(innerWidth - box.width - 8, r.left + r.width / 2 - box.width / 2)) + 'px'
        tip.style.top =
          (r.bottom + box.height + 14 > innerHeight ? Math.max(8, r.top - box.height - 7) : r.bottom + 7) +
          'px'
      }, 500)
    }
    const events = ['pointerdown', 'keydown', 'scroll', 'focusout', 'pointerout']
    document.addEventListener('pointerover', show)
    document.addEventListener('focusin', show)
    for (const evt of events) document.addEventListener(evt, hide, true)
    return () => {
      hide()
      document.removeEventListener('pointerover', show)
      document.removeEventListener('focusin', show)
      for (const evt of events) document.removeEventListener(evt, hide, true)
    }
  }, [])
  return null
}
