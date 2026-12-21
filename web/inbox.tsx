import { useEffect, useRef, useState } from 'react'
import { Bell, X } from './icons'
import { call } from './ui'
import { native } from './controls'
import { nativeNotice, taskLink } from './links'
import type { AttentionItem, PendingRequest } from '../server/attention'

const key = (item: PendingRequest) => item.key + '-' + String(item.number).padStart(2, '0')
export function useInbox(sound: boolean) {
  const [requests, setRequests] = useState<PendingRequest[]>([])
  const [items, setItems] = useState<AttentionItem[]>([])
  const [notice, announce] = useState<string>()
  const enabled = useRef(sound),
    seq = useRef(0)
  const seen = useRef<Set<string> | null>(null)
  enabled.current = sound
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => announce(undefined), 8500)
    return () => clearTimeout(t)
  }, [notice])
  async function check() {
    const token = ++seq.current
    const [rows, all] = await Promise.all([
      call<PendingRequest[]>('inbox'),
      call<AttentionItem[]>('attention'),
    ])
    if (token !== seq.current) return
    setItems(all)
    // O contador do ícone do app conta só o que bloqueia um agente e não foi adiado.
    const blocking = all.filter((i) => i.kind === 'request' || i.kind === 'handoff').length
    const previous = seen.current
    const added = previous ? rows.filter((r) => !previous.has(r.id)) : []
    seen.current = new Set(rows.map((r) => r.id))
    setRequests(rows)
    native(
      'nexoInbox',
      JSON.stringify({
        total: blocking,
        items: rows.slice(0, 12).map((r) => ({ id: r.id, title: key(r) + ' · ' + r.title.slice(0, 72) })),
      }),
    )
    if (added.length) {
      announce(added[0].id)
      if (enabled.current)
        native(
          'nexoNotify',
          nativeNotice('Precisa de você · ' + key(added[0]), taskLink(added[0].key, added[0].number)),
        )
    }
  }
  /** Adia, dispensa ou marca como lido um item da caixa de entrada. */
  async function mark(input: { id: string; action: string; until?: string }) {
    seq.current++
    setItems(await call<AttentionItem[]>('attention_mark', input))
  }
  return { requests, items, notice, check, mark, dismiss: () => announce(undefined) }
}

/** Aviso de pedido novo; a lista completa fica na caixa de entrada. */
export function RequestNotice({
  box,
  open,
  showNotice,
}: {
  box: ReturnType<typeof useInbox>
  open: (request: PendingRequest) => void
  showNotice: boolean
}) {
  const { requests, notice, dismiss } = box
  const latest = requests.find((r) => r.id === notice)
  const select = (r: PendingRequest) => {
    dismiss()
    open(r)
  }
  useEffect(() => {
    const receive = (e: Event) => {
      const r = requests.find((r) => r.id === (e as CustomEvent).detail)
      if (r) select(r)
    }
    window.addEventListener('nexo-request', receive)
    return () => window.removeEventListener('nexo-request', receive)
  }, [requests, open])
  return (
    <>
      {latest && showNotice && (
        <div className="toast request-toast" role="status">
          <button onClick={() => select(latest)}>
            <Bell size={17} />
            <span>
              <small>
                {latest.project} · {key(latest)} precisa de você
              </small>
              <strong>{latest.title}</strong>
            </span>
          </button>
          <button className="icon" aria-label="Dispensar aviso" onClick={dismiss}>
            <X />
          </button>
        </div>
      )}
    </>
  )
}
