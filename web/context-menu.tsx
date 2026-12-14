import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
export type Anchor = { x: number; y: number; dialog?: HTMLDialogElement | null }
export function ContextMenu({
  anchor,
  close,
  children,
}: {
  anchor: Anchor
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const el = ref.current!
    const prev = document.activeElement
    const fit = () => {
      const { offsetWidth: w, offsetHeight: h } = el
      const box = anchor.dialog?.getBoundingClientRect()
      el.style.left = Math.max(10, Math.min(innerWidth - w - 10, anchor.x)) - (box?.left || 0) + 'px'
      el.style.top = Math.max(10, Math.min(innerHeight - h - 10, anchor.y)) - (box?.top || 0) + 'px'
    }
    fit()
    const entries = () => Array.from(el.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    el.focus({ preventScroll: true })
    const down = (e: Event) => {
      if (!el.contains(e.target as Node)) dismiss.current()
    }
    const hide = () => dismiss.current()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        hide()
        if (prev instanceof HTMLElement) prev.focus({ preventScroll: true })
        return
      }
      const list = entries(),
        n = list.length
      if (!n) return
      const i = list.indexOf(document.activeElement as HTMLButtonElement)
      const next = (
        { ArrowDown: (i + 1) % n, ArrowUp: i <= 0 ? n - 1 : i - 1, Home: 0, End: n - 1 } as Record<
          string,
          number
        >
      )[e.key]
      if (next === undefined) return
      e.preventDefault()
      e.stopPropagation()
      list[next].focus()
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('scroll', down, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', hide)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('scroll', down, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', hide)
    }
  }, [anchor])
  // A cada render: itens novos (painéis trocados no lugar) ganham o papel de menu
  // e o foco volta ao primeiro item se o focado saiu da tela.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    for (const b of el.querySelectorAll('button'))
      if (!b.getAttribute('role')) b.setAttribute('role', 'menuitem')
    if (document.activeElement === document.body) el.querySelector<HTMLButtonElement>('button')?.focus()
  })
  const menu = (
    <div
      className="ctx menu"
      ref={ref}
      tabIndex={-1}
      role="menu"
      aria-label="Menu de contexto"
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onClick={(e) => {
        if ((e.target as Element).closest('button')) close()
      }}
    >
      {children}
    </div>
  )
  return createPortal(menu, anchor.dialog || document.querySelector('.app')!)
}
