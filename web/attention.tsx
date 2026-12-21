import { useEffect, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  ArrowUpRight,
  Bell,
  CalendarClock,
  Check,
  CircleX,
  Clock3 as Clock,
  GitPullRequest,
  Inbox,
  ListChecks,
} from './icons'
import { Pop, tabKeys, type Run } from './ui'
import type { AttentionItem, AttentionKind } from '../server/attention'

export const kinds: Record<AttentionKind, { name: string; icon: typeof Bell }> = {
  request: { name: 'Pedido de intervenção', icon: Bell },
  handoff: { name: 'Transferência pendente', icon: ArrowRightLeft },
  checks: { name: 'Verificação do PR falhando', icon: GitPullRequest },
  stalled: { name: 'Tarefa parada', icon: Clock },
  review: { name: 'Em revisão', icon: ListChecks },
  overdue: { name: 'Prazo vencido', icon: CalendarClock },
}
/** O que bloqueia um agente fica na aba Prioridade e entra no contador. */
export const urgent = (item: AttentionItem) => item.kind === 'request' || item.kind === 'handoff'
const keyOf = (item: AttentionItem) => item.key + '-' + String(item.number).padStart(2, '0')
/** Tempo de espera curto: 12 min, 3 h, 2 d. */
export function waiting(since: string, now = Date.now()) {
  const minutes = Math.max(1, Math.round((now - Date.parse(since)) / 60000))
  return minutes < 60
    ? minutes + ' min'
    : minutes < 48 * 60
      ? Math.round(minutes / 60) + ' h'
      : Math.round(minutes / 1440) + ' d'
}
/** Opções de adiar: 1 h, 3 h e amanhã cedo (8h no fuso do Mac). */
export function snoozeOptions(now = new Date()) {
  const later = (hours: number) => new Date(now.getTime() + hours * 3600_000)
  const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8)
  return [
    { name: 'Por 1 hora', until: later(1) },
    { name: 'Por 3 horas', until: later(3) },
    { name: 'Até amanhã cedo', until: morning },
  ]
}
type Mark = (input: { id: string; action: string; until?: string }) => Promise<unknown>

/**
 * Caixa de entrada do dono: tudo que pede atenção em todos os projetos.
 * É só uma vista. Adiar e dispensar não mudam a tarefa.
 */
export function AttentionBox({
  items,
  mark,
  run,
  open,
  actor,
  refresh,
  board,
}: {
  /** Volta ao quadro quando a caixa está limpa. */
  board: () => void
  items: AttentionItem[]
  mark: Mark
  run: Run
  open: (item: AttentionItem) => void
  actor: string
  refresh: () => void
}) {
  const [tab, setTab] = useState<'priority' | 'other'>(() => (items.some(urgent) ? 'priority' : 'other'))
  const [chosen, choose] = useState<string>()
  // Seleção em lote: só itens do mesmo tipo, para a ação valer igual para todos.
  const [picked, setPicked] = useState<string[]>([]),
    [confirming, setConfirming] = useState(false)
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false)
  const root = useRef<HTMLElement>(null)
  const priority = items.filter(urgent),
    other = items.filter((i) => !urgent(i))
  const rows = tab === 'priority' ? priority : other
  const batch = rows.filter((r) => picked.includes(r.id))
  const pick = (r: AttentionItem) => {
    setConfirming(false)
    setPicked((now) =>
      now.includes(r.id)
        ? now.filter((id) => id !== r.id)
        : batch.length && batch[0].kind !== r.kind
          ? [r.id]
          : [...now, r.id],
    )
  }
  useEffect(() => setPicked([]), [tab])
  const resolveAll = async () => {
    setBusy(true)
    try {
      for (const r of batch.filter((b) => !b.locked))
        await run(
          'update_task',
          { taskId: r.taskId, version: r.version, actor, intervention: null },
          undefined,
          false,
        )
      refresh()
    } finally {
      setPicked([])
      setConfirming(false)
      setBusy(false)
    }
  }
  const markAll = async (action: string, until?: Date) => {
    setBusy(true)
    try {
      for (const r of batch) await mark({ id: r.id, action, until: until?.toISOString() })
    } finally {
      setPicked([])
      setBusy(false)
    }
  }
  const item = rows.find((i) => i.id === chosen) || rows[0]
  useEffect(() => setText(''), [item?.id])
  const act = async (action: string, until?: Date) => {
    if (!item) return
    setBusy(true)
    try {
      await mark({ id: item.id, action, until: until?.toISOString() })
    } finally {
      setBusy(false)
    }
  }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    const el = e.target as HTMLElement
    if (
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      document.querySelector('dialog[open]') ||
      el.closest('input,textarea,select,[contenteditable],.menu')
    )
      return
    const k = e.key.toLowerCase()
    const i = rows.indexOf(item!)
    if (k === 'j' || k === 'arrowdown' || k === 'k' || k === 'arrowup') {
      const next = rows[Math.min(rows.length - 1, Math.max(0, i + (k === 'j' || k === 'arrowdown' ? 1 : -1)))]
      if (!next) return
      e.preventDefault()
      choose(next.id)
      root.current?.querySelector<HTMLElement>('[data-item="' + next.id + '"]')?.focus()
    } else if (!item) return
    else if (k === 'enter' && !el.closest('button,a')) open(item)
    else if (k === 'u') void act(item.read ? 'unread' : 'read')
    else if (k === 'x') pick(item)
    else if (k === 'h') {
      e.preventDefault()
      root.current?.querySelector<HTMLElement>('.att-snooze .pop > button')?.click()
    } else if (k === 'backspace' && !urgent(item)) {
      e.preventDefault()
      void act('dismiss')
    }
  }
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])
  const Kind = item && kinds[item.kind].icon
  return (
    <section className="attention-box" ref={root} aria-label="Caixa de entrada">
      <div className="att-list">
        <div role="tablist" className="tabs" onKeyDown={tabKeys}>
          {(
            [
              ['priority', 'Prioridade', priority.length],
              ['other', 'Outras', other.length],
            ] as const
          ).map(([id, name, count]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className={tab === id ? 'active' : ''}
              onClick={() => setTab(id)}
            >
              {name} ({count})
            </button>
          ))}
        </div>
        {rows.length ? (
          <ul>
            {rows.map((r) => {
              const Icon = kinds[r.kind].icon
              return (
                <li key={r.id} className={picked.includes(r.id) ? 'picked' : ''}>
                  <input
                    type="checkbox"
                    aria-label={'Selecionar ' + keyOf(r)}
                    checked={picked.includes(r.id)}
                    onChange={() => pick(r)}
                  />
                  <button
                    data-item={r.id}
                    className={'att-row' + (r === item ? ' selected' : '') + (r.read ? ' read' : '')}
                    aria-current={r === item}
                    onClick={() => choose(r.id)}
                    onDoubleClick={() => open(r)}
                  >
                    <Icon size={15} />
                    <span>
                      <small>
                        {keyOf(r)} · {r.project}
                      </small>
                      <strong>{r.title}</strong>
                      <small>
                        {kinds[r.kind].name} · há {waiting(r.since)}
                      </small>
                    </span>
                    {!r.read && <i aria-label="Não lida" />}
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="att-empty">
            <Inbox size={22} />
            <strong>{tab === 'priority' ? 'Nenhum agente esperando você' : 'Nada mais pede atenção'}</strong>
            <p>
              {tab === 'priority'
                ? 'Pedidos de intervenção e transferências pendentes de todos os projetos aparecem aqui.'
                : 'Tarefas paradas, em revisão, com prazo vencido ou com verificação falhando aparecem aqui.'}
            </p>
            <button className="btn" onClick={board}>
              Ir para o quadro
            </button>
          </div>
        )}
        {batch.length > 0 && (
          <div className="att-bulk" role="toolbar" aria-label="Ações em lote">
            <strong>
              {batch.length} {batch.length === 1 ? 'selecionado' : 'selecionados'}
            </strong>
            {batch[0].kind === 'request' &&
              (confirming ? (
                <button className="btn primary" disabled={busy} onClick={() => void resolveAll()}>
                  Confirmar: resolver {batch.length}
                </button>
              ) : (
                <button className="btn" disabled={busy} onClick={() => setConfirming(true)}>
                  <Check />
                  Resolver todos
                </button>
              ))}
            <button
              className="btn"
              disabled={busy}
              onClick={() => void markAll('snooze', snoozeOptions()[0].until)}
            >
              <Clock />
              Adiar 1 h
            </button>
            {!urgent(batch[0]) && (
              <button className="btn" disabled={busy} onClick={() => void markAll('dismiss')}>
                <CircleX />
                Dispensar
              </button>
            )}
            <button className="btn" onClick={() => (setPicked([]), setConfirming(false))}>
              Limpar
            </button>
          </div>
        )}
      </div>
      {item && Kind && (
        <article className="att-detail" key={item.id}>
          <small>
            {keyOf(item)} · {item.project}
          </small>
          <h2>{item.title}</h2>
          <p className="att-kind">
            <Kind size={15} />
            {kinds[item.kind].name} · há {waiting(item.since)}
            {item.assignee ? ' · ' + item.assignee : ''}
          </p>
          <p className="att-text">{item.detail}</p>
          {item.kind === 'request' && (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                const body = text.trim()
                setBusy(true)
                try {
                  // A resposta fica como comentário da tarefa antes de o pedido sair da caixa.
                  if (
                    body &&
                    !(await run(
                      'add_note',
                      { taskId: item.taskId, author: actor, body, kind: 'comment' },
                      undefined,
                      false,
                    ))
                  )
                    return
                  await run(
                    'update_task',
                    { taskId: item.taskId, version: item.version, actor, intervention: null },
                    'Solicitação resolvida',
                  )
                  refresh()
                } finally {
                  setBusy(false)
                }
              }}
            >
              <textarea
                value={text}
                disabled={item.locked}
                rows={3}
                placeholder={item.locked ? 'Tarefa bloqueada' : 'Responder (opcional)'}
                aria-label={'Responder ' + keyOf(item)}
                onChange={(e) => setText(e.target.value)}
              />
              <button className="btn primary" disabled={busy || item.locked}>
                <Check />
                {text.trim() ? 'Responder e resolver' : 'Resolver'}
              </button>
            </form>
          )}
          <div className="row att-actions">
            <button className="btn" onClick={() => open(item)}>
              <ArrowUpRight />
              Abrir tarefa
            </button>
            <div className="att-snooze">
              <Pop
                title="Adiar"
                align="left"
                button={
                  <>
                    <Clock />
                    Adiar<kbd>H</kbd>
                  </>
                }
              >
                <b>Some até lá. Volta antes se algo mudar.</b>
                {snoozeOptions().map((o) => (
                  <button
                    key={o.name}
                    className="option"
                    role="menuitem"
                    onClick={() => act('snooze', o.until)}
                  >
                    {o.name}
                  </button>
                ))}
                <label className="att-date">
                  Até o dia
                  <input
                    type="date"
                    min={new Date(Date.now() + 86400_000).toLocaleDateString('sv-SE')}
                    onChange={(e) => e.target.value && act('snooze', new Date(e.target.value + 'T08:00:00'))}
                  />
                </label>
              </Pop>
            </div>
            <button className="btn" disabled={busy} onClick={() => act(item.read ? 'unread' : 'read')}>
              {item.read ? 'Marcar como não lida' : 'Marcar como lida'}
              <kbd>U</kbd>
            </button>
            {!urgent(item) && (
              <button className="btn" disabled={busy} onClick={() => act('dismiss')}>
                <CircleX />
                Dispensar
              </button>
            )}
          </div>
        </article>
      )}
    </section>
  )
}
