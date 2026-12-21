import { useWorkspace } from './controls'
import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent as KeyEvent } from 'react'
import {
  CircleDashed,
  CircleCheck,
  UserRound,
  X,
  Check,
  Orbit,
  Box,
  FolderKanban,
  Globe,
  Database,
  Server,
  Cloud,
  Shield,
  Workflow,
  ChartColumn,
  MessagesSquare,
  Camera,
  Tag,
  Bell,
  HardDrive,
  Monitor,
  Keyboard,
  Milestone,
  Radio,
  Cable,
  ChevronsUp,
  Equal,
  ChevronDown,
  Siren,
  CalendarDays,
  MessageSquare,
  FileSearch,
  NexoIcon,
} from './icons'
import { MarkGithubIcon } from '@primer/octicons-react'
import type { Task, Project, Priority, Stage } from '../server/types'
import type { Actions } from '../server/actions'
import type { Store } from '../server/store'
export type Metrics = Awaited<ReturnType<Store['metrics']>>
export type Prefs = {
  theme?: 'dark' | 'light' | 'system'
  layouts?: Record<
    string,
    {
      view: 'board' | 'list'
      collapsed: string[]
      /** Opções de exibição do quadro, por projeto. */
      group?: 'stage' | 'assignee' | 'priority' | 'origin' | 'situation'
      sort?: string
      hidden?: string[]
      done?: 'all' | 'week' | 'none'
      empty?: boolean
    }
  >
  last?: string
  name?: string
  collapsed?: boolean
  hidden?: string[]
  photo?: string | null
  density?: 'normal' | 'compact'
  contrast?: 'normal' | 'high'
  /** Como o detalhe da tarefa abre: painel lateral, diálogo central ou página inteira. */
  detail?: DetailMode
  autoSync?: boolean
  /** Agentes perguntam se devem criar ou vincular um projeto num repositório sem projeto. */
  askProject?: boolean
  sound?: boolean
  bookmarks?: string[]
  /** Visões salvas: filtros e exibição com nome, de um projeto ou de todos. */
  saved?: {
    id: string
    name: string
    projectId?: string
    filter: { priority: string[]; label: string[]; special: string[]; scope: string; agent: string }
    layout: {
      view: 'board' | 'list'
      group: 'stage' | 'assignee' | 'priority' | 'origin' | 'situation'
      sort: string
      hidden: string[]
      done: 'all' | 'week' | 'none'
      empty: boolean
    }
  }[]
  views?: Record<
    string,
    { priority: string[]; label: string[]; special: string[]; sort: string; scope: string; agent: string }
  >
}
export type Init = {
  preferences: Prefs
  config: { mcpServers: { nexo: { command: string; args: string[] } } }
  viaSSH: boolean
  desktop: boolean
  mcpUrl?: string
  configured: boolean
  startupError?: string
  connections: { managed: boolean; active: Connection | null; available: Connection[] }
}
export type Connection = {
  remoteUrl?: string
  id: string
  name: string
  host: string
  db: string
  port: string
  ssh: string
}
export type GH = { connected: boolean; login?: string }
export type DetailMode = 'drawer' | 'dialog' | 'page'
export const stageNames = { todo: 'A fazer', doing: 'Em andamento', review: 'Em revisão', done: 'Concluído' }
export const priorities = { urgent: 'Urgente', high: 'Alta', medium: 'Média', low: 'Baixa' }
export const sample = (p: Project) =>
  p.key === 'ORB' && p.description.startsWith('Projeto de exemplo do Nexo.')
export const titleKey = (p: Project, t: Task) => p.key + '-' + String(t.number).padStart(2, '0')
/** Fuso do sistema de quem usa o app. Todas as datas da interface seguem este valor. */
export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
export const locale = 'pt-BR'
const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
/** Tema efetivo: Sistema segue o macOS; sem preferência, o padrão é escuro. */
export function useTheme(theme?: Prefs['theme']) {
  const [dark, setDark] = useState(darkQuery?.matches ?? true)
  useEffect(() => {
    if (!darkQuery) return
    const change = () => setDark(darkQuery.matches)
    darkQuery.addEventListener('change', change)
    return () => darkQuery.removeEventListener('change', change)
  }, [])
  if (theme === 'system') return dark ? 'dark' : 'light'
  return theme || 'dark'
}
export const systemTheme = () => (darkQuery?.matches === false ? 'light' : 'dark')
/** Minúsculas sem acentos, para comparar textos digitados. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: zone })
export function date(s: string, year = false) {
  return new Date(s + (s.length === 10 ? 'T12:00:00' : ''))
    .toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) })
    .replaceAll(' de ', ' ')
    .replace('.', '')
}
export function time(s: string) {
  return date(s) + ' · ' + new Date(s).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}
export async function call<T = unknown>(op: string, input: object = {}): Promise<T> {
  const res = await fetch(op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.message || 'Não foi possível concluir. Tente novamente.')
  return result
}
export type Command = keyof Actions
/** refresh false adia a recarga do quadro, para lotes que recarregam uma vez no fim. */
export type Run = <T>(
  op: Command,
  input?: object,
  message?: string,
  refresh?: boolean,
) => Promise<T | undefined>
export function github(size = 16) {
  return <MarkGithubIcon size={size} />
}
export function Logo({
  name,
  size = 22,
  provider,
}: {
  name?: string | null
  size?: number
  provider?: string
}) {
  const { agents, actor, photo } = useWorkspace()
  const model = provider || agents.find((a) => a.name === name)?.provider || name
  if (photo && name === actor && !provider)
    return (
      <img
        className="avatar"
        src={photo}
        alt={actor}
        style={{ width: size, height: size, objectFit: 'cover' }}
      />
    )
  const styles = { width: size, height: size, fontSize: Math.floor(size * 0.45) }
  if (!name)
    return (
      <span style={styles} className="avatar none" title="Sem responsável">
        <UserRound size={size * 0.62} />
      </span>
    )
  const brand = [
    'codex',
    'claude',
    'gemini',
    'antigravity',
    'openai',
    'cursor',
    'copilot',
    'grokbot',
    'grok',
  ].find((x) => (model || '').toLowerCase() === x)
  const file =
    brand === 'copilot'
      ? 'githubcopilot'
      : brand && ['codex', 'claude', 'gemini', 'antigravity'].includes(brand)
        ? brand + '-color'
        : brand
  return (
    <span
      className={'avatar ' + (brand || 'person')}
      style={styles}
      title={model && model !== name ? name + ' · ' + model : name}
      aria-label={name}
    >
      {file ? (
        <img alt="" src={file + '.svg'} />
      ) : (
        name
          .trim()
          .split(/[ ._-]/)
          .slice(0, 2)
          .map((x) => x[0])
          .join('')
          .toUpperCase()
          .slice(0, 2)
      )}
    </span>
  )
}
/** Ícones que um projeto pode usar, do conjunto do app. */
export const projectIcons = {
  Box,
  Orbit,
  FolderKanban,
  Globe,
  Database,
  Server,
  Cloud,
  Shield,
  Workflow,
  ChartColumn,
  MessagesSquare,
  Camera,
  Tag,
  Bell,
  HardDrive,
  Monitor,
  Keyboard,
  Milestone,
  Radio,
  Cable,
}
export function ProjectIcon({
  p,
  size = 17,
}: {
  p: Pick<Project, 'icon' | 'color' | 'name'>
  size?: number
}) {
  const Icon =
    (p.icon && Object.hasOwn(projectIcons, p.icon) && projectIcons[p.icon as keyof typeof projectIcons]) ||
    undefined
  // Qualquer outro valor é um emoji: entra como texto, do tamanho do ícone.
  if (p.icon && !Icon)
    return (
      <span
        className="project-emoji"
        style={{ fontSize: size - 2, width: size, height: size }}
        aria-hidden="true"
      >
        {p.icon}
      </span>
    )
  const Shape = Icon || (sample(p as Project) ? Orbit : Box)
  return <Shape color={p.color} size={size} strokeWidth={2} />
}
export function Status({ value }: { value: Stage }) {
  if (value === 'todo') return <CircleDashed className="todo" size={17} strokeWidth={2.5} />
  if (value === 'done') return <CircleCheck className="done" size={17} strokeWidth={2.5} />
  return (
    <svg className={value} width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8.5" stroke="currentColor" strokeWidth="2" />
      <path fill="currentColor" d={value === 'doing' ? 'M10 4a6 6 0 0 1 0 12Z' : 'M10 4a6 6 0 1 1-6 6h6Z'} />
    </svg>
  )
}
export function PriorityIcon({ value }: { value: Priority }) {
  const Icon = { urgent: Siren, high: ChevronsUp, medium: Equal, low: ChevronDown }[value]
  return (
    <span className={'priority ' + value} title={'Prioridade ' + priorities[value].toLowerCase()}>
      <Icon size={15} strokeWidth={2.5} />
    </span>
  )
}
export function Label({ text }: { text: string }) {
  const tone = useWorkspace().project?.labelColors?.[text]
  const codes: Record<string, string> = {
    frontend: 'purple',
    backend: 'blue',
    infra: 'teal',
    design: 'pink',
    docs: 'orange',
    performance: 'green',
    bug: 'red',
  }
  const color = codes[text.toLowerCase()] || ['teal', 'purple', 'blue', 'orange'][text.charCodeAt(0) % 4]
  return (
    <span
      className={'label ' + color}
      title={text}
      style={tone ? { color: 'color-mix(in srgb,' + tone + ' 70%,var(--ink))' } : undefined}
    >
      {text}
    </span>
  )
}
export function Metadata({ t, notes }: { t: Task; notes: number }) {
  const due = t.dueDate
  return (
    <div className="metadata">
      {t.githubIssue && (
        <span>
          {github(13)} #{t.githubIssue}
        </span>
      )}
      {notes > 0 && (
        <span title="Comentários e análises">
          <MessageSquare size={13} />
          {notes}
        </span>
      )}
      {due && (
        <span
          className={due < today() && t.status !== 'done' ? 'overdue' : ''}
          title={'Prazo em ' + date(due, true)}
        >
          <CalendarDays size={13} />
          {date(due)}
        </span>
      )}
    </div>
  )
}
export function Overlay({
  children,
  close,
  kind = '',
  locked = false,
  title,
  tools,
}: {
  children: ReactNode
  close: () => void
  kind?: string
  locked?: boolean
  title: string
  /** Controles do cabeçalho, antes do botão de fechar. */
  tools?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    ;(el.querySelector('[data-focus]') as HTMLElement)?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={kind}
      ref={ref}
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        if (!locked) close()
      }}
      onMouseDown={(e) => {
        if (!locked && e.target === ref.current) close()
      }}
      aria-label={title}
    >
      <section className="dialog-body">
        <header>
          <h2>{title}</h2>
          {tools && <div className="row header-tools">{tools}</div>}
          <button className="icon" aria-label="Fechar" disabled={locked} onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  )
}
export function Pop({
  button,
  title,
  selected,
  children,
  align = 'right',
  className = 'btn',
}: {
  button: ReactNode
  title: string
  selected?: boolean
  children: ReactNode
  align?: string
  className?: string
}) {
  const [show, set] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!show) return
    function away(e: Event) {
      if (!root.current?.contains(e.target as Node)) set(false)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        // Dentro de um diálogo, Esc fecha só o menu. Fora dele não segura o Esc de quem está por cima.
        if (root.current?.closest('dialog')) e.preventDefault()
        set(false)
        root.current?.querySelector('button')?.focus()
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const list = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('.option') || [])
        if (list.length) {
          e.preventDefault()
          const i = list.indexOf(document.activeElement as HTMLButtonElement)
          list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
        }
      }
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [show])
  return (
    <div className="pop" ref={root}>
      <button
        className={className + (show || selected ? ' active' : '')}
        title={title}
        aria-label={title}
        onClick={() => set(!show)}
        aria-haspopup="menu"
        aria-expanded={show}
      >
        {button}
      </button>
      {show && (
        <div
          className={'menu ' + align}
          role="menu"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button')) set(false)
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
/** Setas, Home e End movem entre abas e ativam a escolhida, como no padrão ARIA de abas. */
export function tabKeys(e: KeyEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]:not(:disabled)')]
  const i = tabs.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    e.key === 'Home'
      ? tabs[0]
      : e.key === 'End'
        ? tabs.at(-1)
        : tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
  if (!next) return
  e.preventDefault()
  next.focus()
  next.click()
}
export function Option({
  active,
  action,
  children,
}: {
  active: boolean
  action: () => void
  children: ReactNode
}) {
  return (
    <button type="button" className="option" role="menuitemradio" aria-checked={active} onClick={action}>
      {children}
      {active && <Check size={14} className="end" />}
    </button>
  )
}
export function Empty({
  icon: Icon = FileSearch,
  title,
  children,
}: {
  icon?: NexoIcon
  title: string
  children: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={30} />
      <h3>{title}</h3>
      {children}
    </div>
  )
}
