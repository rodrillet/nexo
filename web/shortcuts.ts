import { useEffect, type RefObject } from 'react'
import type { Project } from '../server/types'
import { sequences } from './commands'

type Page = 'Tarefas' | 'Atividade' | 'Métricas' | 'Memória' | 'Caixa de entrada'

export interface Shortcuts {
  /** Só responde depois do primeiro snapshot. */
  ready: RefObject<boolean>
  /** Projeto aberto; vários atalhos dependem dele. */
  p: Project | undefined
  collapsed: boolean | undefined
  narrow: boolean
  drawer: boolean
  setDrawer: (open: boolean) => void
  show: (dialog: 'library' | 'search' | 'mcp' | 'project' | 'settings') => void
  go: (page: Page) => void
  setAgent: (agent: string) => void
  mineOnly: (mine: boolean) => void
  create: () => void
  toggleSidebar: () => void
  message: (text: string, error?: boolean) => void
  /** A paleta também abre sobre o detalhe da tarefa, para agir nela. */
  taskOpen: boolean
  palette: boolean
}

/** Atalhos globais de teclado e comandos do menu nativo (evento nexo-command). */
export function useShortcuts({
  ready,
  p,
  collapsed,
  narrow,
  drawer,
  setDrawer,
  show,
  go,
  setAgent,
  mineOnly,
  create,
  toggleSidebar,
  message,
  taskOpen,
  palette,
}: Shortcuts) {
  useEffect(() => {
    // Sequência G + tecla: a segunda tecla vale por pouco mais de um segundo.
    let leader = 0
    const key = (e: KeyboardEvent) => {
      if (!ready.current) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && p && taskOpen && !palette) {
        e.preventDefault()
        show('search')
        return
      }
      if (document.querySelector('dialog[open]')) return
      if (
        !e.metaKey &&
        !e.ctrlKey &&
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,[contenteditable=true]')
      )
        return
      if (e.key === 'Escape') setDrawer(false)
      if (e.metaKey || e.ctrlKey) {
        if (e.shiftKey && e.key.toLowerCase() === 'l') {
          e.preventDefault()
          show('library')
        }
        if (e.shiftKey && e.key.toLowerCase() === 'f' && p) {
          e.preventDefault()
          go('Tarefas')
          setAgent('')
          mineOnly(true)
        }
        if (e.key.toLowerCase() === 'k' && p) {
          e.preventDefault()
          show('search')
        }
        if (e.key === 'b') {
          e.preventDefault()
          toggleSidebar()
        }
        if (e.shiftKey && e.key.toLowerCase() === 'm') {
          e.preventDefault()
          show('mcp')
        }
        if (['1', '2', '3'].includes(e.key) && p) {
          e.preventDefault()
          mineOnly(false)
          go((['Tarefas', 'Atividade', 'Métricas'] as const)[Number(e.key) - 1])
        }
        if (e.key.toLowerCase() === 'n') {
          e.preventDefault()
          if (p && !e.shiftKey) create()
          else show('project')
        }
        if (e.key === ',') {
          e.preventDefault()
          show('settings')
        }
      } else if (e.altKey) return
      else if (p && Date.now() - leader < 1300 && e.key.toLowerCase() in sequences) {
        const page = sequences[e.key.toLowerCase() as keyof typeof sequences]
        leader = 0
        e.preventDefault()
        setAgent('')
        mineOnly(page === 'Minhas tarefas')
        go(page === 'Minhas tarefas' ? 'Tarefas' : page)
      } else if (e.key.toLowerCase() === 'g') leader = Date.now()
      else if (e.key === 'c' && p) create()
    }
    function command(e: Event) {
      if (!ready.current) return
      if (document.querySelector('dialog[open]')) {
        message('Conclua ou feche o painel aberto antes de usar o menu.', true)
        return
      }
      const action = (e as CustomEvent<string>).detail
      if (action === 'task') {
        if (p) create()
        else show('project')
      }
      if (action === 'settings' || action === 'mcp') show(action)
      if (action === 'search' && p) show('search')
    }
    window.addEventListener('nexo-command', command)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('nexo-command', command)
    }
  }, [p, collapsed, narrow, drawer, taskOpen, palette])
}
