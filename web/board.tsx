import { ContextMenu } from './context-menu'
import { useState, useRef, useEffect, type CSSProperties, type ReactNode } from 'react'
import {
  ArrowRightLeft,
  Bookmark,
  Plus,
  List,
  Columns3,
  ListFilter,
  X,
  Settings2,
  CircleAlert,
  CircleDashed,
  Clock3,
  Monitor,
  Copy,
  ClipboardList,
  ChevronDown,
  CalendarClock,
} from './icons'
import type { Task, Stage, Project, Column, Session } from '../server/types'
import {
  Logo,
  Status,
  PriorityIcon,
  Pop,
  Option,
  priorities,
  titleKey,
  today,
  date,
  stageNames,
  Empty,
  type Prefs,
  type Run,
  fold,
} from './ui'
import { useWorkspace, copy, Select } from './controls'
import { Confirm, TaskActions } from './management'
import { Rules } from './rules'
import { AgentsLive } from './agents-live'
import { NeedsYou, Stalled, stalledRows } from './needs-you'
import { TaskCard, needs, requested, completion, trails, type AgentState, type CardPull } from './task-card'
import { useStageMotion } from './stage-motion'
import { runAt } from './trace'
import { sequences } from './commands'
import { newViewId, sameView, viewsFor, type ViewState } from './views'
export type BoardProps = {
  /** Mensagem breve da janela, a mesma das demais ações. */
  notify: (text: string, error?: boolean) => void
  p: Project
  tasks: Task[]
  noteCounts: Record<string, number>
  /** Visão salva em uso, a que deve ser aplicada agora e o aviso de que já foi. */
  viewId: string
  setViewId: (id: string) => void
  applied?: ViewState
  consumed: () => void
  open: (t: Task) => void
  create: (s: Stage, columnId?: string) => void
  run: Run
  actor: string
  agent: string
  setAgent: (x: string) => void
  agents: string[]
  prefs: Prefs
  save: (p: Prefs) => Promise<boolean>
  manage: () => void
  mine: boolean
  resetMine: () => void
  /** Tarefa com o detalhe aberto, para destacar o cartão. */
  openId?: string
}
const sorts = [
  'Fila manual',
  'Prioridade',
  'Prazo',
  'Mais recentes',
  'Atualizadas',
  'Progresso',
  'Tempo registrado',
  'Título',
]
const toggles = [
  'Pedidos para mim',
  'Sem responsável',
  'Sem prazo',
  'Vence hoje',
  'Com dependências',
  'Travadas',
  'Sessão ativa',
  'Timer ativo',
  'GitHub',
  'Sem etiquetas',
  'Favoritas',
  'Aguardando aceite',
  'Esperando dependência',
]
type Layout = NonNullable<Prefs['layouts']>[string]
type Grouping = NonNullable<Layout['group']>
const groupings: Record<Grouping, string> = {
  stage: 'Etapa',
  assignee: 'Responsável',
  priority: 'Prioridade',
  origin: 'Origem',
  situation: 'Situação do agente',
}
// O que o cartão do quadro pode esconder; o seletor fica em workspace.css.
const cardParts: [string, string][] = [
  ['key', 'Chave'],
  ['priority', 'Prioridade'],
  ['labels', 'Etiquetas'],
  ['steps', 'Etapas'],
  ['pull', 'GitHub'],
  ['notes', 'Comentários'],
  ['origin', 'Origem'],
  ['due', 'Prazo'],
]
const doneViews = { all: 'Todas', week: 'Últimos 7 dias', none: 'Ocultar' } as const
/** Um grupo do quadro: coluna de etapa ou recorte por responsável, prioridade, origem ou situação. */
type Group = {
  id: string
  name: string
  icon: ReactNode
  column?: Column
  /** Mudança gravada ao soltar um cartão aqui; sem ela o grupo é derivado e não aceita arraste. */
  change?: Record<string, unknown>
}
// Filtros salvos com os nomes anteriores continuam valendo.
const renamed: Record<string, string> = { 'Precisa de mim': 'Pedidos para mim', Bloqueadas: 'Travadas' }
const current = (names: string[]) => names.map((n) => renamed[n] ?? n)
export function Board({
  notify,
  p,
  tasks,
  noteCounts,
  open,
  create,
  run,
  actor,
  agent,
  setAgent,
  agents,
  prefs,
  save,
  manage,
  mine,
  resetMine,
  openId,
  viewId,
  setViewId,
  applied,
  consumed,
}: BoardProps) {
  const { sessions, git, desktopId, recipients } = useWorkspace()
  // Movimento otimista: o cartão fica no destino enquanto a gravação não volta.
  const [moved, setMoved] = useState<{
    id: string
    columnId: string
    status: Task['status']
    position: number
  }>()
  const scroller = useRef<HTMLDivElement>(null)
  useStageMotion(scroller, moved?.id)
  const cards = moved ? tasks.map((t) => (t.id === moved.id ? { ...t, ...moved } : t)) : tasks
  const running = new Map(sessions.filter((s) => s.active).map((s) => [s.taskId, s.agent]))
  // Origem do cartão: ambiente da sessão ativa ou, sem ela, da mais recente.
  const origins = new Map<string, Session>()
  for (const s of sessions) {
    const seen = origins.get(s.taskId)
    if (!seen || (s.active && !seen.active) || (s.active === seen.active && s.lastSeenAt > seen.lastSeenAt))
      origins.set(s.taskId, s)
  }
  const paths = trails(sessions)
  // Estado do agente no cartão: pedido aberto, sessão calada há mais de 30 minutos ou andando.
  const seenAt = new Map<string, number>()
  for (const s of sessions)
    if (s.active) seenAt.set(s.taskId, Math.max(seenAt.get(s.taskId) ?? 0, Date.parse(s.lastSeenAt)))
  // Pedir intervenção encerra a sessão do agente: o pedido aberto vale mesmo sem sessão viva.
  const stateOf = (t: Task): AgentState | undefined =>
    t.intervention && t.status !== 'done'
      ? 'needs'
      : !seenAt.has(t.id)
        ? undefined
        : Date.now() - seenAt.get(t.id)! > 30 * 60_000
          ? 'silent'
          : 'running'
  const counts = new Map<string, number>()
  const pulls = new Map<string, CardPull & { at: string }>()
  for (const e of git) {
    counts.set(e.taskId, (counts.get(e.taskId) || 0) + 1)
    if (e.kind !== 'pr' || !e.state) continue
    const seen = pulls.get(e.taskId)
    if (!seen || e.createdAt > seen.at)
      pulls.set(e.taskId, {
        by: runAt(
          e.metadata?.stateAt || e.createdAt,
          sessions.filter((s) => s.taskId === e.taskId),
        )?.agent,
        ref: e.ref,
        state: e.metadata?.draft && e.state === 'open' ? 'draft' : e.state,
        checks: e.checks ?? (e.metadata?.tests ? 'local' : undefined),
        at: e.createdAt,
      })
  }
  // Modo e colunas recolhidas voltam por projeto ao trocar de quadro ou reabrir o app.
  const layout = prefs.layouts?.[p.id]
  const [view, setView] = useState<'board' | 'list'>(layout?.view ?? 'board'),
    [sort, setSort] = useState(sorts.includes(layout?.sort ?? '') ? layout!.sort! : sorts[0]),
    [group, setGroup] = useState<Grouping>(layout?.group ?? 'stage'),
    [hidden, setHidden] = useState<string[]>(layout?.hidden ?? []),
    [doneView, setDoneView] = useState<keyof typeof doneViews>(layout?.done ?? 'all'),
    [showEmpty, setShowEmpty] = useState(layout?.empty ?? true),
    [display, setDisplay] = useState(false),
    [displaySide, setDisplaySide] = useState(''),
    [priority, setPriority] = useState<string[]>([]),
    [label, setLabel] = useState<string[]>([]),
    [special, setSpecial] = useState<string[]>([]),
    [scope, setScope] = useState(''),
    [filter, setFilter] = useState(false)
  const [moving, setMoving] = useState<Task>(),
    [hover, setHover] = useState(''),
    [collapsed, setCollapsed] = useState<string[]>(layout?.collapsed ?? []),
    [menu, setMenu] = useState<{ task: Task; x: number; y: number }>(),
    [menuPanel, setMenuPanel] = useState<'main' | 'move' | 'stage' | 'priority' | 'assign'>('main'),
    [quick, setQuick] = useState<{ lane: string; text: string; busy?: boolean }>(),
    [remove, setRemove] = useState<Task>()
  const remember = (next: Partial<Layout>) =>
    void save({
      layouts: {
        ...prefs.layouts,
        [p.id]: { view, collapsed, group, sort, hidden, done: doneView, empty: showEmpty, ...next },
      },
    })
  // Cada escolha de exibição vale na hora e fica guardada por projeto.
  const show = {
    group: (v: Grouping) => (setGroup(v), remember({ group: v })),
    sort: (v: string) => (setSort(v), remember({ sort: v })),
    hidden: (v: string[]) => (setHidden(v), remember({ hidden: v })),
    done: (v: keyof typeof doneViews) => (setDoneView(v), remember({ done: v })),
    empty: (v: boolean) => (setShowEmpty(v), remember({ empty: v })),
  }
  // Visão salva: o quadro atual vira um retrato comparável com o que foi guardado.
  const nowView: ViewState = {
    filter: { priority, label, special, scope, agent },
    layout: { view, group, sort, hidden, done: doneView, empty: showEmpty },
  }
  const activeView = viewsFor(prefs.saved, p.id).find((v) => v.id === viewId)
  const [naming, setNaming] = useState<{ name: string; all: boolean }>()
  const applyView = ({ filter: f, layout: l }: ViewState) => {
    setPriority(f.priority)
    setLabel(f.label)
    setSpecial(current(f.special))
    setScope(f.scope)
    setAgent(f.agent)
    setView(l.view)
    setGroup(l.group)
    setSort(sorts.includes(l.sort) ? l.sort : sorts[0])
    setHidden(l.hidden)
    setDoneView(l.done)
    setShowEmpty(l.empty)
    remember(l)
  }
  useEffect(() => {
    if (!applied) return
    applyView(applied)
    consumed()
  }, [applied])
  const saveView = () => {
    const name = naming?.name.trim()
    if (!name) return
    const id = newViewId()
    void save({
      saved: [...(prefs.saved || []), { id, name, projectId: naming!.all ? undefined : p.id, ...nowView }],
    })
    setViewId(id)
    setNaming(undefined)
    setFilter(false)
  }
  const customDisplay =
    group !== 'stage' || sort !== sorts[0] || hidden.length > 0 || doneView !== 'all' || !showEmpty
  const resetDisplay = () => {
    setGroup('stage')
    setSort(sorts[0])
    setHidden([])
    setDoneView('all')
    setShowEmpty(true)
    remember({ group: 'stage', sort: sorts[0], hidden: [], done: 'all', empty: true })
  }
  const chooseView = (next: 'board' | 'list') => {
    setView(next)
    remember({ view: next })
  }
  const collapse = (next: string[]) => {
    setCollapsed(next)
    remember({ collapsed: next })
  }
  const openMenu = (next?: { task: Task; x: number; y: number }) => {
    setMenuPanel('main')
    setMenu(next)
  }
  const [picked, setPicked] = useState<string[]>([])
  const anchor = useRef<string | undefined>(undefined)
  // ⌘ alterna uma tarefa; Shift seleciona o intervalo visível desde a última escolhida.
  const pickCard = (id: string, range = false) => {
    const order = filtered.map((t) => t.id)
    const from = anchor.current ? order.indexOf(anchor.current) : -1
    const to = order.indexOf(id)
    if (range && from >= 0 && to >= 0) {
      const span = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      setPicked((prev) => [...new Set([...prev, ...span])])
    } else setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    anchor.current = id
  }
  /**
   * Aplica a mesma mudança a cada tarefa selecionada e visível, com a versão de
   * cada uma, e recarrega o quadro só no fim.
   */
  async function batch(change: Record<string, unknown>, text: string) {
    const list = pickedTasks
    setPicked([])
    for (const [i, t] of list.entries()) {
      const last = i === list.length - 1
      await run(
        'update_task',
        {
          taskId: t.id,
          version: t.version,
          actor,
          completeSteps: change.status === 'done' || undefined,
          ...change,
        },
        last ? text.replace('{n}', String(list.length)) : undefined,
        last,
      )
    }
  }
  useEffect(() => {
    if (!picked.length) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setPicked([])
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [picked.length])
  const [text, setText] = useState('')
  const search = useRef<HTMLInputElement>(null)
  // "/" foca o filtro de texto, como em buscadores e editores.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.key !== '/' || e.metaKey || e.ctrlKey || el.closest('input,textarea,[contenteditable],dialog'))
        return
      e.preventDefault()
      search.current?.focus()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const bookmarks = prefs.bookmarks || []
  const panel = useRef<HTMLDivElement>(null)
  const now = today()
  const late = (t: Task) => t.status !== 'done' && !!t.dueDate && t.dueDate < now
  const scopes: [string, string, (t: Task) => boolean][] = [
    ['open', 'Abertas', (t) => t.status !== 'done'],
    ['late', 'Atrasadas', late],
    ['doing', 'Em andamento', (t) => t.status === 'doing'],
    ['review', 'Em revisão', (t) => t.status === 'review'],
    ['done', 'Concluídas', (t) => t.status === 'done'],
  ]
  const toggle = (arr: string[], key: string) =>
    arr.includes(key) ? arr.filter((x) => x !== key) : [...arr, key]
  const labels = [...new Set([...Object.keys(p.labelColors), ...tasks.flatMap((t) => t.labels)])]
  const count = priority.length + label.length + special.length
  const hasFilters = !!(count || agent || mine || scope || text.trim())
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const matches = (t: Task, k: string) =>
    [
      requested(t, desktopId),
      !t.assignee,
      !t.dueDate,
      t.dueDate === now,
      t.dependsOn.length > 0,
      t.locked,
      running.has(t.id),
      !!t.timerStartedAt,
      !!(counts.get(t.id) || t.githubIssue),
      !t.labels.length,
      !!prefs.bookmarks?.includes(t.id),
      !!t.handoffPending,
      t.status !== 'done' && t.dependsOn.some((id) => byId.get(id)?.status !== 'done'),
    ][toggles.indexOf(k)]
  const needle = fold(text.trim())
  const days = (due: string) => {
    const n = Math.round((Date.parse(now) - Date.parse(due)) / 86_400_000)
    return n === 1 ? '1 dia' : n + ' dias'
  }
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
  const filtered = cards.filter(
    (t) =>
      (t.status !== 'done' ||
        doneView === 'all' ||
        (doneView === 'week' && (t.completedAt ?? t.updatedAt) >= weekAgo)) &&
      (!needle ||
        fold(titleKey(p, t) + ' ' + t.title + ' ' + t.labels.join(' ') + ' ' + (t.assignee ?? '')).includes(
          needle,
        )) &&
      (!mine || needs(t, actor, desktopId)) &&
      (!scope || scopes.find((s) => s[0] === scope)?.[2](t)) &&
      (!agent || (agent === '-' ? !t.assignee : t.assignee === agent)) &&
      (!priority.length || priority.includes(t.priority)) &&
      (!label.length || label.some((l) => t.labels.includes(l))) &&
      special.every((k) => matches(t, k)),
  )
  const overdue = filtered.filter(late).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
  // O lote age só sobre o que está à vista: filtros não escondem efeitos.
  const pickedTasks = filtered.filter((t) => picked.includes(t.id) && !t.locked)
  const pickedHidden = picked.length - pickedTasks.length
  const pickable = filtered.filter((t) => !t.locked)
  const pr = Object.keys(priorities)
  const at = Date.now()
  const elapsed = (t: Task) =>
    t.elapsedSeconds + (t.timerStartedAt ? Math.max(0, at - Date.parse(t.timerStartedAt)) / 1000 : 0)
  // Agrupa uma vez por render em vez de filtrar a lista inteira para cada coluna.
  const stalled = new Set(group === 'situation' ? stalledRows(cards, sessions, git).map((r) => r.t.id) : [])
  const originOf = (t: Task) => origins.get(t.id)?.environment || origins.get(t.id)?.client || ''
  const groupOf = (t: Task) =>
    group === 'assignee'
      ? 'a:' + (t.assignee ?? '')
      : group === 'priority'
        ? 'p:' + t.priority
        : group === 'origin'
          ? 'o:' + originOf(t)
          : group === 'situation'
            ? 's:' +
              (t.intervention
                ? 'needs'
                : running.has(t.id)
                  ? 'running'
                  : stalled.has(t.id)
                    ? 'stalled'
                    : 'idle')
            : t.columnId || t.status
  const allGroups: Group[] =
    group === 'assignee'
      ? [...new Set([...agents, ...filtered.flatMap((t) => (t.assignee ? [t.assignee] : []))]), ''].map(
          (name) => ({
            id: 'a:' + name,
            name: name || 'Sem responsável',
            icon: <Logo name={name || null} size={18} />,
            change: { assignee: name || null },
          }),
        )
      : group === 'priority'
        ? Object.entries(priorities).map(([key, name]) => ({
            id: 'p:' + key,
            name,
            icon: <PriorityIcon value={key as Task['priority']} />,
            change: { priority: key },
          }))
        : group === 'origin'
          ? [...new Set(filtered.map(originOf))]
              .sort((a, b) => (a ? (b ? a.localeCompare(b) : -1) : 1))
              .map((name) => ({
                id: 'o:' + name,
                name: name || 'Sem sessão',
                icon: name ? <Monitor size={16} /> : <CircleDashed size={16} />,
              }))
          : group === 'situation'
            ? [
                {
                  id: 's:needs',
                  name: 'Precisa de você',
                  icon: <CircleAlert size={16} className="attention" />,
                },
                { id: 's:running', name: 'Em execução', icon: <i className="running" /> },
                { id: 's:stalled', name: 'Parada', icon: <Clock3 size={16} /> },
                { id: 's:idle', name: 'Sem sessão', icon: <CircleDashed size={16} /> },
              ]
            : p.columns.map((c) => ({ id: c.id, name: c.name, icon: <Status value={c.status} />, column: c }))
  const lanes = new Map<string, Task[]>()
  for (const t of filtered) {
    const lane = groupOf(t)
    const list = lanes.get(lane)
    if (list) list.push(t)
    else lanes.set(lane, [t])
  }
  const sorted = (id: string) =>
    [...(lanes.get(id) ?? [])].sort((a, b) => {
      switch (sort) {
        case 'Prioridade':
          return pr.indexOf(a.priority) - pr.indexOf(b.priority)
        case 'Prazo':
          return (a.dueDate || 'z').localeCompare(b.dueDate || 'z')
        case 'Mais recentes':
          return b.number - a.number
        case 'Atualizadas':
          return b.updatedAt.localeCompare(a.updatedAt)
        case 'Progresso':
          return (completion(b) || 0) - (completion(a) || 0)
        case 'Tempo registrado':
          return elapsed(b) - elapsed(a)
        case 'Título':
          return a.title.localeCompare(b.title)
        default:
          return a.position - b.position
      }
    })
  const groups = showEmpty ? allGroups : allGroups.filter((g) => lanes.has(g.id))
  // Vale em qualquer agrupamento: o cartão continua também no grupo de origem.
  const lateLane = view === 'board' && overdue.length > 0
  const clear = () => {
    setText('')
    setPriority([])
    setLabel([])
    setSpecial([])
    setScope('')
    setAgent('')
    resetMine()
  }
  function target(id: string, y: number, el: HTMLElement) {
    if (sort !== sorts[0]) return id
    const before = [...el.querySelectorAll<HTMLElement>('[data-card]')].find((card) => {
      const r = card.getBoundingClientRect()
      return y < r.top + r.height / 2 && card.dataset.card !== moving?.id
    })
    return before?.dataset.card || id
  }
  function drop(c: Column, marker: string) {
    const t = moving
    setMoving(undefined)
    setHover('')
    if (!t || p.locked || t.locked) return
    const same = (t.columnId || t.status) === c.id,
      beforeId = marker === c.id ? null : marker
    const list = sorted(c.id)
    if (
      same &&
      (sort !== sorts[0] || (list[list.findIndex((x) => x.id === t.id) + 1]?.id || null) === beforeId)
    )
      return
    const anchor = beforeId ? list.find((x) => x.id === beforeId) : undefined
    const position = anchor
      ? anchor.position - 0.5
      : Math.max(0, ...list.filter((x) => x.id !== t.id).map((x) => x.position)) + 1
    setMoved({ id: t.id, columnId: c.id, status: c.status, position })
    // Em erro, run() avisa e recarrega o quadro; o cartão volta à origem.
    void run('update_task', {
      taskId: t.id,
      version: t.version,
      status: c.status,
      columnId: c.id,
      beforeId,
      // Mover para concluído pela interface é a verificação humana do checklist.
      completeSteps: c.status === 'done' || undefined,
      actor,
    }).finally(() => setMoved(undefined))
  }
  // Soltar num grupo que não é etapa troca o responsável ou a prioridade.
  function regroup(g: Group) {
    const t = moving
    setMoving(undefined)
    setHover('')
    if (!t || !g.change || p.locked || t.locked || groupOf(t) === g.id) return
    void run(
      'update_task',
      { taskId: t.id, version: t.version, actor, ...g.change },
      titleKey(p, t) + ' · ' + groupings[group] + ': ' + g.name,
    )
  }
  useEffect(() => {
    if (!filter && !display) return
    function dismiss(e: Event) {
      if (e.target instanceof Element && e.target.closest('.ctx,.filter-box')) return
      setFilter(false)
      setDisplay(false)
      openMenu(undefined)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setFilter(false)
        setDisplay(false)
        openMenu(undefined)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', key)
    }
  }, [filter, display])
  // Teclado do quadro: navegar entre cartões e agir no cartão em foco ou sob o ponteiro.
  const areas = useRef(new Map<string, HTMLElement>())
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  const leader = useRef(0)
  onKey.current = (e) => {
    const el = e.target as HTMLElement
    if (e.metaKey || e.ctrlKey || document.querySelector('dialog[open]')) return
    if (e.key === 'F6') {
      // F6 alterna entre as áreas da janela; cada uma lembra o último foco.
      const names = ['aside', '.toolbar', '.board-scroll', '.agents-live'].filter((n) =>
        document.querySelector(n),
      )
      const now = document.activeElement as HTMLElement | null
      const at = names.findIndex((n) => now?.closest(n))
      if (at >= 0 && now) areas.current.set(names[at], now)
      const next = names[(at + (e.shiftKey ? -1 : 1) + names.length) % names.length]
      const kept = areas.current.get(next)
      const target = kept?.isConnected
        ? kept
        : document
            .querySelector(next)
            ?.querySelector<HTMLElement>('[data-card],button:not(:disabled),input,[tabindex="0"]')
      e.preventDefault()
      target?.focus()
      return
    }
    if (el.closest('input,textarea,select,[contenteditable],.menu')) return
    // A segunda tecla de uma sequência G + tecla é da navegação, não do cartão.
    if (!e.altKey && e.key.toLowerCase() === 'g') return void (leader.current = Date.now())
    if (Date.now() - leader.current < 1300 && e.key.toLowerCase() in sequences)
      return void (leader.current = 0)
    const focused =
      (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-card]') ?? null
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const moves = ['j', 'k', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']
    if (moves.includes(k) && !e.altKey) {
      if (!focused && document.activeElement !== document.body) return
      e.preventDefault()
      if (!focused) return scroller.current?.querySelector<HTMLElement>('[data-card]')?.focus()
      const lane = focused.closest('[data-lane]')
      const own = [...(lane?.querySelectorAll<HTMLElement>('[data-card]') ?? [])]
      const i = own.indexOf(focused)
      if (k === 'j' || k === 'ArrowDown') own[Math.min(i + 1, own.length - 1)]?.focus()
      else if (k === 'k' || k === 'ArrowUp') own[Math.max(i - 1, 0)]?.focus()
      else {
        const filled = [...(scroller.current?.querySelectorAll('[data-lane]') ?? [])].filter((l) =>
          l.querySelector('[data-card]'),
        )
        const side = filled[filled.indexOf(lane!) + (k === 'ArrowRight' ? 1 : -1)]
        const list = side?.querySelectorAll<HTMLElement>('[data-card]')
        list?.[Math.min(i, list.length - 1)]?.focus()
      }
      return
    }
    const card = focused ?? scroller.current?.querySelector<HTMLElement>('[data-card]:hover')
    const t = card && byId.get(card.dataset.card!)
    if (!card || !t) return
    if (e.altKey) {
      // ⌥⇧↑ e ⌥⇧↓ levam o cartão ao topo ou ao fim da coluna, na fila manual.
      const column = p.columns.find((c) => c.id === (t.columnId || t.status))
      if (!e.shiftKey || !(k === 'ArrowUp' || k === 'ArrowDown')) return
      if (!column || group !== 'stage' || sort !== sorts[0] || p.locked || t.locked) return
      const list = sorted(column.id)
      const edge = k === 'ArrowUp' ? list[0] : list.at(-1)
      e.preventDefault()
      if (edge?.id === t.id) return
      void run(
        'update_task',
        {
          taskId: t.id,
          version: t.version,
          status: column.status,
          columnId: column.id,
          beforeId: k === 'ArrowUp' ? edge!.id : null,
          actor,
        },
        titleKey(p, t) + (k === 'ArrowUp' ? ' no topo de ' : ' no fim de ') + column.name,
      )
      return
    }
    if (k === 'x') {
      e.preventDefault()
      pickCard(t.id, e.shiftKey)
    } else if (k === 'a' || k === 'p' || k === 'e') {
      if (p.locked || t.locked) return
      e.preventDefault()
      const r = card.getBoundingClientRect()
      setMenuPanel(k === 'a' ? 'assign' : k === 'p' ? 'priority' : 'stage')
      setMenu({ task: t, x: r.left + 14, y: r.top + 30 })
    } else if (k === 'd' || k === 'l') {
      // Prazo e etiqueta ficam na faixa de fatos do detalhe: abre a tarefa já no campo.
      if (p.locked || t.locked) return
      e.preventDefault()
      open(t)
      const field = k === 'd' ? '.fact button[aria-label="Prazo"]' : '.add-label input'
      const focus = (tries: number) => {
        const el = document.querySelector<HTMLElement>('dialog[open] ' + field)
        if (el) {
          el.focus()
          if (k === 'd') el.click()
        } else if (tries) setTimeout(() => focus(tries - 1), 60)
      }
      focus(10)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const showMenu = (t: Task, x: number, y: number) => {
    openMenu({
      task: t,
      x,
      y,
    })
  }
  const selection = picked.length ? (
    <div className="batch-bar" role="toolbar" aria-label="Operações em lote">
      <strong>
        {pickedTasks.length} {pickedTasks.length === 1 ? 'tarefa selecionada' : 'tarefas selecionadas'}
      </strong>
      {pickedHidden > 0 && (
        <small>
          {pickedHidden} {pickedHidden === 1 ? 'fica de fora' : 'ficam de fora'} (filtro ou trava)
        </small>
      )}
      <Select
        label="Mover selecionadas"
        value=""
        onChange={(id) => {
          const col = p.columns.find((x) => x.id === id)
          if (col)
            void batch(
              { status: col.status, columnId: col.id, beforeId: null },
              '{n} tarefas movidas para ' + col.name,
            )
        }}
        items={[
          { value: '', label: 'Mover para…' },
          ...p.columns.map((c) => ({ value: c.id, label: c.name })),
        ]}
      />
      <Select
        label="Atribuir selecionadas"
        value=""
        onChange={(name) => {
          if (name) void batch({ assignee: name === '-' ? null : name }, '{n} tarefas atribuídas')
        }}
        items={[
          { value: '', label: 'Atribuir a…' },
          { value: '-', label: 'Sem responsável' },
          ...agents.map((a) => ({ value: a, label: a })),
        ]}
      />
      <Select
        label="Prioridade das selecionadas"
        value=""
        onChange={(level) => {
          if (level)
            void batch(
              { priority: level },
              '{n} tarefas com prioridade ' + priorities[level as Task['priority']],
            )
        }}
        items={[
          { value: '', label: 'Prioridade…' },
          ...Object.entries(priorities).map(([value, label]) => ({ value, label })),
        ]}
      />
      {pickable.length > pickedTasks.length && (
        <button className="btn" onClick={() => setPicked(pickable.map((t) => t.id))}>
          Selecionar todas ({pickable.length})
        </button>
      )}
      <button className="btn" onClick={() => setPicked([])}>
        Limpar seleção
      </button>
    </div>
  ) : null
  return (
    <>
      {selection}
      <div className={'toolbar' + (hasFilters ? ' filtered' : '')}>
        <div className="switch">
          <button
            className={view === 'board' ? 'chosen' : ''}
            aria-label="Kanban"
            title="Kanban"
            onClick={() => chooseView('board')}
          >
            <Columns3 />
            <span>Kanban</span>
          </button>
          <button
            className={view === 'list' ? 'chosen' : ''}
            aria-label="Lista"
            title="Lista"
            onClick={() => chooseView('list')}
          >
            <List />
            <span>Lista</span>
          </button>
        </div>
        <div className="totals">
          {scopes.map(([key, text, match]) => (
            <button
              key={key}
              className={scope === key ? 'on' : ''}
              aria-pressed={scope === key}
              title={'Filtrar · ' + text}
              onClick={() => setScope(scope === key ? '' : key)}
            >
              <i className={key} />
              <b>{tasks.filter(match).length}</b>
              <span>{text}</span>
            </button>
          ))}
        </div>
        <Rules projectId={p.id} locked={p.locked} run={run} actor={actor} />
        <div className="spacer" />
        <input
          ref={search}
          className="board-search"
          type="search"
          value={text}
          placeholder="Filtrar  /"
          aria-label="Filtrar tarefas por texto"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (setText(''), e.currentTarget.blur())}
        />
        {hasFilters && (
          <button className="clear" onClick={clear} title="Limpar todos os filtros">
            <X size={13} />
            {filtered.length}/{tasks.length}
          </button>
        )}
        <Pop
          title={'Responsável · ' + (agent ? (agent === '-' ? 'Sem responsável' : agent) : 'Todos')}
          className="avatars"
          button={
            <>
              {agents.slice(0, 4).map((a) => (
                <Logo name={a} size={25} key={a} />
              ))}
              {agents.length > 4 && <span className="avatar more">+{agents.length - 4}</span>}
              {!agents.length && <Logo />}
            </>
          }
        >
          <b>Responsável</b>
          <Option active={!agent} action={() => setAgent('')}>
            Todos
          </Option>
          {[...agents, '-'].map((a) => (
            <Option key={a} active={agent === a} action={() => setAgent(agent === a ? '' : a)}>
              <Logo name={a === '-' ? null : a} size={19} />
              {a === '-' ? 'Sem responsável' : a}
            </Option>
          ))}
        </Pop>
        <div className="pop filter-box" ref={panel}>
          <button
            className={'btn ' + (filter || count ? 'active' : '')}
            aria-expanded={filter}
            onClick={() => (setDisplay(false), setFilter(!filter))}
            title="Combinar prioridades, prazos, dependências e badges"
          >
            <ListFilter />
            Filtrar{count ? ' · ' + count : ''}
          </button>
          {filter && (
            <div className="menu multi">
              <div className="row">
                <strong>Filtros</strong>
                <button className="end clear" onClick={clear}>
                  Limpar tudo
                </button>
              </div>
              {(
                [
                  ['Prioridade', Object.keys(priorities), priority, setPriority],
                  ['Situação', toggles, special, setSpecial],
                  ['Badges', labels, label, setLabel],
                ] as const
              ).map(
                ([heading, list, chosen, change]) =>
                  list.length > 0 && (
                    <div key={heading}>
                      <b>{heading}</b>
                      <div className="checks">
                        {list.map((k) => (
                          <button
                            key={k}
                            aria-pressed={chosen.includes(k)}
                            onClick={() => change(toggle(chosen, k))}
                          >
                            {heading === 'Prioridade' ? (
                              <>
                                <PriorityIcon value={k as Task['priority']} />
                                {priorities[k as Task['priority']]}
                              </>
                            ) : (
                              k
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  ),
              )}
              {naming ? (
                <form
                  className="view-save"
                  onSubmit={(e) => {
                    e.preventDefault()
                    saveView()
                  }}
                >
                  <input
                    autoFocus
                    maxLength={60}
                    aria-label="Nome da visão"
                    placeholder="Nome da visão"
                    value={naming.name}
                    onChange={(e) => setNaming({ ...naming, name: e.target.value })}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={naming.all}
                      onChange={(e) => setNaming({ ...naming, all: e.target.checked })}
                    />
                    Valer para todos os projetos
                  </label>
                  <button className="btn" disabled={!naming.name.trim()}>
                    Salvar visão
                  </button>
                </form>
              ) : (
                <div className="row view-save">
                  <button onClick={() => setNaming({ name: '', all: false })}>
                    Salvar como visão na barra lateral
                  </button>
                </div>
              )}
              <button className="btn primary" onClick={() => setFilter(false)}>
                Ver {filtered.length} de {tasks.length} tarefas
              </button>
            </div>
          )}
        </div>
        <div className="pop filter-box display-box">
          <button
            className={'btn ' + (display || customDisplay ? 'active' : '')}
            aria-expanded={display}
            aria-label="Exibição"
            onClick={(e) => {
              // Com a barra quebrada em duas linhas o botão fica à esquerda: o menu abre para a direita.
              const box = e.currentTarget.getBoundingClientRect()
              const edge = e.currentTarget.closest('main')?.getBoundingClientRect().left ?? 0
              setDisplaySide(box.right - 420 < edge ? ' left' : '')
              setFilter(false)
              setDisplay(!display)
            }}
            title={
              'Exibição · ' +
              (view === 'board' ? 'Quadro' : 'Lista') +
              ' por ' +
              groupings[group].toLowerCase()
            }
          >
            <Settings2 />
            Exibição
          </button>
          {display && (
            <div className={'menu multi display-menu' + displaySide}>
              <div className="row">
                <strong>Exibição</strong>
                {customDisplay && (
                  <button className="end clear" onClick={resetDisplay}>
                    Voltar ao padrão
                  </button>
                )}
              </div>
              <div>
                <b>Agrupar por</b>
                <div className="checks">
                  {(Object.keys(groupings) as Grouping[]).map((k) => (
                    <button key={k} aria-pressed={group === k} onClick={() => show.group(k)}>
                      {groupings[k]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <b>Ordenar por</b>
                <div className="checks">
                  {sorts.map((s) => (
                    <button key={s} aria-pressed={sort === s} onClick={() => show.sort(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <b>O cartão mostra</b>
                <div className="checks">
                  {cardParts.map(([k, name]) => (
                    <button
                      key={k}
                      aria-pressed={!hidden.includes(k)}
                      onClick={() => show.hidden(toggle(hidden, k))}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <b>Concluídas</b>
                <div className="checks">
                  {(Object.keys(doneViews) as (keyof typeof doneViews)[]).map((k) => (
                    <button key={k} aria-pressed={doneView === k} onClick={() => show.done(k)}>
                      {doneViews[k]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <b>Grupos vazios</b>
                <div className="checks">
                  <button aria-pressed={showEmpty} onClick={() => show.empty(true)}>
                    Mostrar
                  </button>
                  <button aria-pressed={!showEmpty} onClick={() => show.empty(false)}>
                    Ocultar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        <button
          className="icon"
          onClick={manage}
          aria-label="Configurar etapas"
          title="Adicionar, ordenar e colorir etapas"
        >
          <Columns3 size={18} />
        </button>
      </div>
      {activeView && (
        <div className="view-bar" role="status">
          <ListFilter size={14} />
          <strong>{activeView.name}</strong>
          {!sameView(activeView, nowView) && (
            <>
              <span>alterada</span>
              <button
                className="btn"
                onClick={() =>
                  save({
                    saved: (prefs.saved || []).map((v) =>
                      v.id === activeView.id ? { ...v, ...nowView } : v,
                    ),
                  })
                }
              >
                Salvar alterações
              </button>
              <button className="btn" onClick={() => applyView(activeView)}>
                Voltar
              </button>
            </>
          )}
          <button
            className="icon tiny"
            title="Sair da visão"
            aria-label="Sair da visão"
            onClick={() => setViewId('')}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {count > 0 && (
        <div className="filter-chips" aria-label="Filtros em uso">
          {(
            [
              [priority, setPriority, (k: string) => priorities[k as Task['priority']]],
              [special, setSpecial, (k: string) => k],
              [label, setLabel, (k: string) => k],
            ] as const
          ).flatMap(([chosen, change, name]) =>
            chosen.map((k) => (
              <button key={name(k)} title="Remover filtro" onClick={() => change(toggle(chosen, k))}>
                {name(k)}
                <X size={12} />
              </button>
            )),
          )}
        </div>
      )}
      <NeedsYou p={p} tasks={tasks} run={run} open={open} actor={actor} />
      <Stalled p={p} tasks={tasks} open={open} />
      {filtered.length === 0 && tasks.length > 0 ? (
        <Empty title="Nenhuma tarefa com esses filtros">
          <button className="btn" onClick={clear}>
            Limpar filtros
          </button>
        </Empty>
      ) : (
        <div
          ref={scroller}
          className={'board-scroll ' + view}
          data-group={group}
          data-hide={hidden.join(' ') || undefined}
          style={{ '--lanes': groups.length + (lateLane ? 1 : 0) } as CSSProperties}
        >
          {view === 'list' && (
            <div className="list-header">
              {['Chave', 'Tarefa', 'Prioridade', 'Responsável', 'Criada em', 'Prazo'].map((v) => (
                <span key={v}>{v}</span>
              ))}
            </div>
          )}
          {lateLane && (
            // Coluna derivada: lista quem passou do prazo sem tirar o cartão da etapa real.
            <section className="lane lane-late" aria-label="Atrasadas">
              <div className="lane-head">
                <span className="stage">
                  <CalendarClock size={17} />
                  <span>Atrasadas</span>
                  <span className="count">{overdue.length}</span>
                </span>
              </div>
              <div className="card-stack">
                {overdue.map((t) => (
                  <button key={t.id} className="late-row" onClick={() => open(t)} title="Abrir a tarefa">
                    <span>
                      <code>{titleKey(p, t)}</code>
                      <small>
                        <Status value={t.status} />
                        {stageNames[t.status]}
                      </small>
                    </span>
                    <strong>{t.title}</strong>
                    <small className="overdue">
                      <CalendarClock size={13} />
                      {date(t.dueDate!)} · {days(t.dueDate!)}
                    </small>
                  </button>
                ))}
              </div>
            </section>
          )}
          {groups.map((g) => {
            const c = g.column
            const items = sorted(g.id),
              folded = collapsed.includes(g.id)
            return (
              <section
                key={g.id}
                data-lane={g.id}
                className={'lane ' + (hover === g.id ? 'append' : '')}
                style={{ '--lane': c?.color ?? 'var(--muted)' } as CSSProperties}
                onDragOver={(e) => {
                  if (!moving || !(c || g.change)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  setHover(c ? target(c.id, e.clientY, e.currentTarget) : g.id)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (c) drop(c, target(c.id, e.clientY, e.currentTarget))
                  else regroup(g)
                }}
              >
                <div className="lane-head">
                  <button
                    className="stage"
                    aria-expanded={!folded}
                    onClick={() => collapse(toggle(collapsed, g.id))}
                    title={(folded ? 'Expandir ' : 'Recolher ') + g.name}
                  >
                    {g.icon}
                    <span>{g.name}</span>
                    <span className="count">{items.length}</span>
                    {folded && <ChevronDown size={14} />}
                  </button>
                  <div className="spacer" />
                  {c && (
                    <button
                      className="icon tiny"
                      disabled={p.locked}
                      onClick={() => create(c.status, c.id)}
                      title={'Adicionar em ' + c.name}
                      aria-label={'Adicionar em ' + c.name}
                    >
                      <Plus />
                    </button>
                  )}
                </div>
                {!folded && (
                  <div className="card-stack">
                    {moving && !items.length && (c || g.change) && (
                      <p className="drop-hint">
                        Solte aqui para {c ? 'mover para ' + c.name : 'trocar para ' + g.name}
                      </p>
                    )}
                    {items.map((t) => (
                      <TaskCard
                        key={t.id}
                        t={t}
                        p={p}
                        isList={view === 'list'}
                        running={running}
                        notes={noteCounts[t.id] || 0}
                        origin={origins.get(t.id)?.environment || origins.get(t.id)?.client}
                        gitEvents={counts.get(t.id)}
                        trail={paths.get(t.id)}
                        pull={pulls.get(t.id)}
                        agentState={stateOf(t)}
                        opened={openId === t.id}
                        bookmarked={bookmarks.includes(t.id)}
                        picked={picked.includes(t.id)}
                        moving={moving?.id === t.id}
                        landed={moved?.id === t.id}
                        before={hover === t.id}
                        overdue={late(t)}
                        desktopId={desktopId}
                        recipients={recipients}
                        onDragStart={() => setMoving(t)}
                        onDragEnd={() => {
                          setMoving(undefined)
                          setHover('')
                        }}
                        onMenu={(x, y) => showMenu(t, x, y)}
                        onPick={(range) => pickCard(t.id, range)}
                        onOpen={() => open(t)}
                      />
                    ))}
                    {c && !p.locked && quick?.lane === c.id ? (
                      // Criação rápida: Enter cria e mantém o campo para a próxima; Esc fecha.
                      <form
                        className="quick-add"
                        onSubmit={async (e) => {
                          e.preventDefault()
                          const title = quick.text.trim()
                          if (!title || quick.busy) return
                          setQuick({ ...quick, busy: true })
                          const made = await run(
                            'create_task',
                            { projectId: p.id, title, status: c.status, columnId: c.id, actor },
                            'Tarefa criada em ' + c.name,
                          )
                          setQuick({ lane: c.id, text: made ? '' : title })
                        }}
                      >
                        <input
                          autoFocus
                          value={quick.text}
                          maxLength={512}
                          placeholder="Título da tarefa"
                          aria-label={'Nova tarefa em ' + c.name}
                          onChange={(e) => setQuick({ ...quick, text: e.target.value })}
                          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setQuick(undefined))}
                          onBlur={() => !quick.text.trim() && setQuick(undefined)}
                        />
                        <small>Enter cria · Esc fecha</small>
                      </form>
                    ) : (
                      c &&
                      !p.locked && (
                        <button
                          className="add"
                          onClick={() => setQuick({ lane: c.id, text: '' })}
                          title={'Adicionar tarefa em ' + c.name + ' · título e Enter'}
                        >
                          <Plus size={14} />
                          Adicionar tarefa
                        </button>
                      )
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
      <AgentsLive p={p} tasks={cards} open={open} />
      {menu && (
        <ContextMenu anchor={menu} close={() => openMenu(undefined)}>
          <b>
            {titleKey(p, menu.task)} · {menu.task.title}
          </b>
          {menuPanel === 'assign' ? (
            <>
              <small className="menu-group">Atribuir a</small>
              {[...agents, '']
                .filter((a) => a !== (menu.task.assignee ?? ''))
                .map((a) => (
                  <button
                    key={a}
                    className="option"
                    onClick={() => {
                      void run(
                        'update_task',
                        { taskId: menu.task.id, version: menu.task.version, assignee: a || null, actor },
                        titleKey(p, menu.task) + (a ? ' atribuída a ' + a : ' sem responsável'),
                      )
                      openMenu(undefined)
                    }}
                  >
                    <Logo name={a || null} size={18} />
                    {a || 'Sem responsável'}
                  </button>
                ))}
            </>
          ) : menuPanel !== 'main' ? (
            <>
              {menuPanel !== 'priority' && <small className="menu-group">Mover para</small>}
              {p.columns
                .filter((c) => menuPanel !== 'priority' && c.id !== (menu.task.columnId || menu.task.status))
                .map((c) => (
                  <button
                    key={c.id}
                    className="option"
                    onClick={() => {
                      void run('update_task', {
                        taskId: menu.task.id,
                        version: menu.task.version,
                        status: c.status,
                        columnId: c.id,
                        beforeId: null,
                        completeSteps: c.status === 'done' || undefined,
                        actor,
                      })
                      openMenu(undefined)
                    }}
                  >
                    <i className="menu-dot" style={{ background: c.color }} aria-hidden />
                    {c.name}
                  </button>
                ))}
              {menuPanel !== 'stage' && <small className="menu-group">Prioridade</small>}
              {Object.entries(priorities)
                .filter(([key]) => menuPanel !== 'stage' && key !== menu.task.priority)
                .map(([key, label]) => (
                  <button
                    key={key}
                    className="option"
                    onClick={() => {
                      void run('update_task', {
                        taskId: menu.task.id,
                        version: menu.task.version,
                        priority: key,
                        actor,
                      })
                      openMenu(undefined)
                    }}
                  >
                    <PriorityIcon value={key as Task['priority']} />
                    {label}
                  </button>
                ))}
            </>
          ) : (
            <>
              <button
                className="option"
                onClick={() => {
                  open(menu.task)
                  openMenu(undefined)
                }}
              >
                <ClipboardList size={15} />
                Abrir detalhes
              </button>
              <button
                className="option"
                onClick={() => {
                  void copy(titleKey(p, menu.task)).then((ok) =>
                    notify(ok ? 'Chave copiada' : 'Não foi possível copiar.', !ok),
                  )
                  openMenu(undefined)
                }}
              >
                <Copy size={15} />
                Copiar chave
              </button>
              <button
                className="option"
                onClick={() => {
                  void save({ bookmarks: toggle(bookmarks, menu.task.id) })
                  openMenu(undefined)
                }}
              >
                <Bookmark />
                {bookmarks.includes(menu.task.id) ? 'Remover dos favoritos' : 'Favoritar tarefa'}
              </button>
              <button
                className="option"
                onClick={() => {
                  const t = menu.task
                  const text = [
                    titleKey(p, t) + ' · ' + t.title,
                    t.description,
                    t.handoff && 'Próximo passo · ' + t.handoff,
                    ...t.steps.map((step) => '- [' + (step.done ? 'x' : ' ') + '] ' + step.title),
                  ]
                    .filter(Boolean)
                    .join('\n')
                  void copy(text).then((ok) =>
                    notify(ok ? 'Resumo copiado' : 'Não foi possível copiar.', !ok),
                  )
                  openMenu(undefined)
                }}
              >
                <Copy />
                Copiar resumo em Markdown
              </button>
              {!menu.task.locked && !p.locked && (
                <button
                  className="option"
                  onClick={(e) => {
                    // Troca o conteúdo do menu sem fechá-lo.
                    e.stopPropagation()
                    setMenuPanel('move')
                  }}
                >
                  <ArrowRightLeft size={15} />
                  Mover ou priorizar…
                </button>
              )}
              <hr />
              <TaskActions
                t={menu.task}
                {...{ run, p, actor }}
                close={() => openMenu(undefined)}
                remove={() => setRemove(menu.task)}
              />
            </>
          )}
        </ContextMenu>
      )}
      {remove && <Confirm target={remove} run={run} actor={actor} close={() => setRemove(undefined)} />}
    </>
  )
}
