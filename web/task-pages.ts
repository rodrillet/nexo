import { useState, useEffect, useRef } from 'react'
import type { DetailCursor, DetailPage, DetailTab } from '../server/types'
import { call } from './ui'

type Page = DetailPage & { key: string }
const empty = (key: string): Page => ({ key, items: [], sessions: [], next: null })
function merge(prev: Page, more: DetailPage): Page {
  return {
    key: prev.key,
    next: more.next,
    items: [...new Map([...prev.items, ...more.items].map((x) => [x.id, x])).values()],
    sessions: [...new Map([...prev.sessions, ...more.sessions].map((x) => [x.id, x])).values()],
  }
}
export function useTaskPages(taskId: string | undefined, tab: DetailTab | 'github', signal: string) {
  const key = taskId + ':' + tab
  const [page, setPage] = useState(() => empty(key))
  const [loading, setLoading] = useState(false)
  const [error, fail] = useState('')
  const seq = useRef(0)
  const current = useRef(page)
  const shown = page.key === key ? page : empty(key)
  async function read(append = false) {
    if (!taskId || tab === 'github') return
    const token = ++seq.current
    const old = current.current.key === key ? current.current : empty(key)
    let result = append ? old : empty(key)
    setLoading(true)
    fail('')
    try {
      // Ao receber alterações, mantenha o trecho já aberto, mesmo se chegaram notas no topo.
      const oldest = old.items.at(-1)?.id
      do {
        const cursor: DetailCursor | null = result.next
        const next = await call<DetailPage>('task_page', { taskId, tab, cursor })
        if (seq.current !== token) return
        result = merge(result, next)
        if (append || !oldest || next.items.some((x) => x.id === oldest)) break
      } while (result.next && result.items.length <= old.items.length + 30)
      current.current = result
      setPage(result)
    } catch (e) {
      if (seq.current === token) fail((e as Error).message)
    } finally {
      if (seq.current === token) setLoading(false)
    }
  }
  useEffect(() => {
    if (current.current.key !== key) {
      current.current = empty(key)
      setPage(current.current)
      fail('')
      setLoading(false)
    }
    void read()
    return () => {
      seq.current++
    }
  }, [key, signal])
  return { page: shown, loading, error, more: () => void read(!error && !!shown.next) }
}
