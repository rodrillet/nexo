import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronLeft, ChevronRight, CalendarDays, Search, ArrowRight, X } from './icons'
import type { Agent, Rule, Session, Task, Project } from '../server/types'
import type { GitEvent } from '../server/github-events'
export const Workspace = createContext<{
  recipients: import('../server/attention').Recipient[]
  desktopId?: string
  tasks: Task[]
  project?: Project
  agents: Agent[]
  sessions: Session[]
  rules: Rule[]
  git: GitEvent[]
  actor: string
  photo?: string | null
}>({ recipients: [], tasks: [], agents: [], sessions: [], rules: [], git: [], actor: '' })
export const useWorkspace = () => useContext(Workspace)
/** Salva um arquivo: no app usa o painel nativo do macOS, no navegador baixa o arquivo. */
export function saveFile(name: string, text: string, type = 'text/csv') {
  if (native('nexoSave', JSON.stringify({ name, text }))) return
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
/** Linhas em CSV com aspas quando preciso; BOM para o Excel reconhecer UTF-8. */
export function csv(rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v)
    return /[",\n;]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
  }
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\n')
}
export function native(name: string, data: string) {
  const bridge = (
    window as Window & {
      webkit?: { messageHandlers?: Record<string, { postMessage: (arg: string) => void }> }
    }
  ).webkit?.messageHandlers?.[name]
  if (!bridge) return false
  bridge.postMessage(data)
  return true
}
/** Copia pela ponte nativa ou pela API do navegador; devolve false se falhar. */
export async function copy(value: string) {
  try {
    if (!native('nexoCopy', value)) await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}
export const palette = ['#a78bfa', '#719ff7', '#48c8bf', '#64ce93', '#f2b455', '#f68676', '#eb83be']
export function Colors({
  value,
  change,
  auto = false,
}: {
  value: string
  change: (x: string) => void
  auto?: boolean
}) {
  return (
    <div className="row colors">
      {auto && (
        <button type="button" title="Automática" className="auto-color" onClick={() => change('')}>
          {!value && <Check />}
        </button>
      )}
      {[...new Set([...palette, ...(value ? [value] : [])])].map((c, i) => (
        <button
          type="button"
          key={c}
          title={['Violeta', 'Azul', 'Turquesa', 'Verde', 'Âmbar', 'Coral', 'Rosa'][i] || c}
          aria-pressed={c === value}
          onClick={() => change(c)}
          style={{ background: c }}
        >
          {value === c && <Check />}
        </button>
      ))}
    </div>
  )
}
type FloatProps = {
  label: string
  value: ReactNode
  panel: (close: () => void) => ReactNode
  disabled?: boolean
  className?: string
}
function Float({ label, value, panel, disabled, className }: FloatProps) {
  const [pos, setPos] = useState<{
    left: number
    top?: number
    bottom?: number
    width: number
    maxHeight: number
  }>()
  const id = useId(),
    anchor = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null)
  const close = () => {
    setPos(undefined)
    anchor.current?.focus({ preventScroll: true })
  }
  const open = () => {
    const r = anchor.current!.getBoundingClientRect()
    const width = Math.min(window.innerWidth - 32, Math.max(className === 'calendar' ? 292 : 220, r.width))
    const below = window.innerHeight - r.bottom
    const up = below < 300 && r.top > below
    setPos({
      left: Math.min(r.left, window.innerWidth - width - 16),
      width,
      maxHeight: Math.min(362, (up ? r.top : below) - 16),
      ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
    })
  }
  useEffect(() => {
    if (!pos) return
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node))
        setPos(undefined)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        close()
      }
      if (e.key === 'Tab') setPos(undefined)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const opts = Array.from(box.current?.querySelectorAll<HTMLElement>('[role=option]') || [])
        if (!opts.length) return
        e.preventDefault()
        const index = opts.indexOf(document.activeElement as HTMLElement)
        opts[(index + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus()
      }
    }
    const target =
      box.current?.querySelector<HTMLElement>('input') ||
      box.current?.querySelector<HTMLElement>('[aria-selected=true]') ||
      box.current?.querySelector<HTMLElement>('button')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', outside, true)
    }
  }, [pos])
  const parent = anchor.current?.closest('dialog') || document.querySelector('.app')
  return (
    <>
      <button
        type="button"
        className="picker"
        aria-expanded={!!pos}
        aria-haspopup="listbox"
        aria-label={label}
        aria-controls={pos ? id : undefined}
        disabled={disabled}
        ref={anchor}
        onClick={() => (pos ? close() : open())}
        onKeyDown={(e) => {
          if (!pos && e.key === 'ArrowDown') {
            e.preventDefault()
            open()
          }
        }}
      >
        {value}
        <ChevronDown size={15} />
      </button>
      {pos &&
        parent &&
        createPortal(
          <div
            ref={box}
            id={id}
            style={pos}
            className={'choices ' + (className || '')}
            onClick={(e) => e.stopPropagation()}
          >
            {panel(close)}
          </div>,
          parent,
        )}
    </>
  )
}
type Choice = { value: string; label: string; icon?: ReactNode; detail?: string }
export function Select({
  label,
  value,
  items,
  onChange,
  disabled,
  placeholder = 'Selecionar',
  extra,
}: {
  label: string
  value: string
  items: Choice[]
  onChange: (v: string) => void
  disabled?: boolean
  placeholder?: string
  extra?: { text: string; click: () => void }
}) {
  const current = items.find((x) => x.value === value)
  return (
    <Float
      label={label}
      disabled={disabled}
      value={
        <>
          {current?.icon}
          <span>{current?.label || placeholder}</span>
        </>
      }
      panel={(close) => <Choices {...{ label, value, items, onChange, extra, close }} />}
    />
  )
}
function Choices({
  label,
  value,
  items,
  onChange,
  extra,
  close,
}: {
  label: string
  value: string
  items: Choice[]
  onChange: (v: string) => void
  extra?: { text: string; click: () => void }
  close: () => void
}) {
  const [q, Q] = useState('')
  const results = items.filter((i) =>
    (i.label + ' ' + (i.detail || '')).toLowerCase().includes(q.toLowerCase()),
  )
  const choose = (v: string) => {
    close()
    onChange(v)
  }
  return (
    <>
      {items.length > 6 && (
        <div className="choice-search">
          <Search size={15} />
          <input
            aria-label="Filtrar opções"
            placeholder="Buscar…"
            value={q}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (results.length) choose(results[0].value)
              }
            }}
            onChange={(e) => Q(e.target.value)}
          />
        </div>
      )}
      <div role="listbox" aria-label={label}>
        {results.map((i) => (
          <button
            type="button"
            role="option"
            key={i.value}
            aria-selected={i.value === value}
            onClick={() => choose(i.value)}
          >
            {i.icon}
            <span>{i.label}</span>
            {i.detail && <small>{i.detail}</small>}
            {i.value === value && <Check size={15} />}
          </button>
        ))}
        {!results.length && <p>Sem resultados</p>}
      </div>
      {extra && (
        <button
          type="button"
          className="highlight"
          onClick={() => {
            close()
            extra.click()
          }}
        >
          {extra.text}
          <ArrowRight size={14} />
        </button>
      )}
    </>
  )
}
const iso = (d: Date) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
export function Deadline({ value, change }: { value: string; change: (s: string) => void }) {
  const [month, setMonth] = useState(() => (value ? new Date(value + 'T12:00:00') : new Date()))
  const base = new Date(month.getFullYear(), month.getMonth(), 1)
  return (
    <Float
      className="calendar"
      label="Prazo"
      value={
        <>
          <CalendarDays size={16} />
          <span>{value ? new Date(value + 'T12:00:00').toLocaleDateString('pt-BR') : 'Sem prazo'}</span>
        </>
      }
      panel={(close) => {
        const pick = (v: string) => {
          change(v)
          close()
        }
        return (
          <>
            <div className="row">
              {[-1, 1].map((i) => (
                <button
                  type="button"
                  key={i}
                  className="icon"
                  aria-label={i < 0 ? 'Mês anterior' : 'Mês seguinte'}
                  onClick={() => setMonth(new Date(base.getFullYear(), base.getMonth() + i, 1))}
                >
                  {i < 0 ? <ChevronLeft /> : <ChevronRight />}
                </button>
              ))}
              <strong>{base.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</strong>
            </div>
            <div className="days">
              {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((s) => (
                <small key={s}>{s}</small>
              ))}
              {Array.from({ length: 42 }, (_, i) => {
                const d = new Date(base.getFullYear(), base.getMonth(), 1 - base.getDay() + i),
                  v = iso(d)
                return (
                  <button
                    type="button"
                    key={v}
                    aria-label={v}
                    className={
                      value === v
                        ? 'picked'
                        : d.getMonth() !== base.getMonth()
                          ? 'other'
                          : v === iso(new Date())
                            ? 'today'
                            : ''
                    }
                    onClick={() => pick(v)}
                  >
                    {d.getDate()}
                  </button>
                )
              })}
            </div>
            <div className="row">
              <button type="button" onClick={() => pick(iso(new Date()))}>
                Hoje
              </button>
              <button type="button" onClick={() => pick('')}>
                <X size={14} />
                Sem prazo
              </button>
            </div>
          </>
        )
      }}
    />
  )
}
export function StepsNav({
  names,
  index,
  go,
  allowed,
}: {
  names: string[]
  index: number
  go: (i: number) => void
  allowed: boolean
}) {
  return (
    <div className="wizard-head">
      {names.map((n, i) => (
        <button
          type="button"
          key={n}
          className={i === index ? 'here' : i < index ? 'visited' : ''}
          onClick={() => go(i)}
          disabled={!allowed && i > index}
        >
          <span>{i < index ? <Check size={14} /> : i + 1}</span>
          {n}
        </button>
      ))}
    </div>
  )
}
