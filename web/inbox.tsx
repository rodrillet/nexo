import { useEffect, useRef, useState } from 'react'
import { Bell, ChevronRight, X } from './icons'
import { Pop, call } from './ui'
import { native } from './controls'
import { nativeNotice, taskLink } from './links'
import type { AttentionItem, PendingRequest } from '../server/attention'
import type { Project } from '../server/types'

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

export function RequestMenu({
  box,
  open,
  projects,
  showNotice,
}: {
  box: ReturnType<typeof useInbox>
  open: (request: PendingRequest) => void
  projects: Project[]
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
      <Pop
        title="Pedidos de intervenção"
        className="icon attention-bell"
        button={
          <>
            <Bell />
            {requests.length > 0 && <span>{requests.length > 99 ? '99+' : requests.length}</span>}
          </>
        }
      >
        <b>Pendências · {requests.length}</b>
        {!requests.length ? (
          <p className="inbox-empty">Nenhum pedido em aberto.</p>
        ) : (
          requests.map((r) => (
            <button key={r.id} className="option inbox-option" onClick={() => select(r)} title={r.title}>
              <span>
                <small>
                  {key(r)} · {r.project}
                  {!projects.some((p) => p.id === r.projectId) ? ' · oculto' : ''}
                </small>
                <strong>{r.title}</strong>
              </span>
              <ChevronRight size={14} />
            </button>
          ))
        )}
      </Pop>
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
