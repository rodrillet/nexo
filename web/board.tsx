import { ContextMenu } from './context-menu'
import { useState, useRef, useEffect, type CSSProperties } from 'react'
import {
  ArrowRightLeft,
  Bookmark,
  Plus,
  List,
  Columns3,
  ListFilter,
  ArrowDownWideNarrow,
  X,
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
import { NeedsYou, Stalled } from './needs-you'
import { TaskCard, needs, requested, completion, trails, type CardPull } from './task-card'
import { useStageMotion } from './stage-motion'
import { runAt } from './trace'
export type BoardProps = {
  /** Mensagem breve da janela, a mesma das demais ações. */
  notify: (text: string, error?: boolean) => void
  p: Project
  tasks: Task[]
  noteCounts: Record<string, number>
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
    [sort, setSort] = useState(sorts[0]),
    [priority, setPriority] = useState<string[]>([]),
    [label, setLabel] = useState<string[]>([]),
    [special, setSpecial] = useState<string[]>([]),
    [scope, setScope] = useState(''),
    [filter, setFilter] = useState(false)
  const [moving, setMoving] = useState<Task>(),
    [hover, setHover] = useState(''),
    [collapsed, setCollapsed] = useState<string[]>(layout?.collapsed ?? []),
    [menu, setMenu] = useState<{ task: Task; x: number; y: number }>(),
    [menuPanel, setMenuPanel] = useState<'main' | 'move'>('main'),
    [remove, setRemove] = useState<Task>()
  const remember = (next: { view?: 'board' | 'list'; collapsed?: string[] }) =>
    void save({
      layouts: {
        ...prefs.layouts,
        [p.id]: { view: next.view ?? view, collapsed: next.collapsed ?? collapsed },
      },
    })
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
  const bookmarks = prefs.bookmarks || [],
    preset = prefs.views?.[p.id]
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
  const filtered = cards.filter(
    (t) =>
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
  const pr = Object.keys(priorities)
  const at = Date.now()
  const elapsed = (t: Task) =>
    t.elapsedSeconds + (t.timerStartedAt ? Math.max(0, at - Date.parse(t.timerStartedAt)) / 1000 : 0)
  // Agrupa uma vez por render em vez de filtrar a lista inteira para cada coluna.
  const lanes = new Map<string, Task[]>()
  for (const t of filtered) {
    const lane = t.columnId || t.status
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
  useEffect(() => {
    if (!filter) return
    function dismiss(e: Event) {
      if (e.target instanceof Element && e.target.closest('.ctx,.filter-box')) return
      setFilter(false)
      openMenu(undefined)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setFilter(false)
        openMenu(undefined)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', key)
    }
  }, [filter])
  const show = (t: Task, x: number, y: number) => {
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
      <button className="btn" onClick={() => setPicked([])}>
        Limpar seleção
      </button>
    </div>
  ) : null
  return (
    <>
      {selection}
      <div className="toolbar">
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
              {text}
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
            onClick={() => setFilter(!filter)}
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
              <div className="row view-save">
                <button
                  onClick={() =>
                    save({
                      views: { ...prefs.views, [p.id]: { priority, label, special, scope, agent, sort } },
                    })
                  }
                >
                  {preset ? 'Substituir filtro salvo' : 'Salvar filtro neste Mac'}
                </button>
                {preset && (
                  <button
                    onClick={() => {
                      setPriority(preset.priority)
                      setLabel(preset.label)
                      setSpecial(current(preset.special))
                      setScope(preset.scope)
                      setSort(preset.sort)
                      setAgent(preset.agent)
                      setFilter(false)
                    }}
                  >
                    Aplicar salvo
                  </button>
                )}
              </div>
              <button className="btn primary" onClick={() => setFilter(false)}>
                Ver {filtered.length} de {tasks.length} tarefas
              </button>
            </div>
          )}
        </div>
        <Pop
          title={'Ordenar · ' + sort}
          selected={sort !== sorts[0]}
          button={
            <>
              <ArrowDownWideNarrow />
              {sort === sorts[0] ? 'Ordenar' : sort}
            </>
          }
        >
          <b>Ordenar por</b>
          {sorts.map((s) => (
            <Option key={s} active={sort === s} action={() => setSort(s)}>
              {s}
            </Option>
          ))}
        </Pop>
        <button
          className="icon"
          onClick={manage}
          aria-label="Configurar etapas"
          title="Adicionar, ordenar e colorir etapas"
        >
          <Columns3 size={18} />
        </button>
      </div>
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
          style={
            { '--lanes': p.columns.length + (view === 'board' && overdue.length ? 1 : 0) } as CSSProperties
          }
        >
          {view === 'list' && (
            <div className="list-header">
              {['Chave', 'Tarefa', 'Prioridade', 'Responsável', 'Criada em', 'Prazo'].map((v) => (
                <span key={v}>{v}</span>
              ))}
            </div>
          )}
          {view === 'board' && overdue.length > 0 && (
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
          {p.columns.map((c) => {
            const items = sorted(c.id),
              folded = collapsed.includes(c.id)
            return (
              <section
                key={c.id}
                data-lane={c.id}
                className={'lane ' + (hover === c.id ? 'append' : '')}
                style={{ '--lane': c.color } as CSSProperties}
                onDragOver={(e) => {
                  if (!moving) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  setHover(target(c.id, e.clientY, e.currentTarget))
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  drop(c, target(c.id, e.clientY, e.currentTarget))
                }}
              >
                <div className="lane-head">
                  <button
                    className="stage"
                    aria-expanded={!folded}
                    onClick={() => collapse(toggle(collapsed, c.id))}
                    title={(folded ? 'Expandir ' : 'Recolher ') + c.name}
                  >
                    <Status value={c.status} />
                    <span>{c.name}</span>
                    <span className="count">{items.length}</span>
                    {folded && <ChevronDown size={14} />}
                  </button>
                  <div className="spacer" />
                  <button
                    className="icon tiny"
                    disabled={p.locked}
                    onClick={() => create(c.status, c.id)}
                    title={'Adicionar em ' + c.name}
                    aria-label={'Adicionar em ' + c.name}
                  >
                    <Plus />
                  </button>
                </div>
                {!folded && (
                  <div className="card-stack">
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
                        onMenu={(x, y) => show(t, x, y)}
                        onPick={(range) => pickCard(t.id, range)}
                        onOpen={() => open(t)}
                      />
                    ))}
                    {!p.locked && (
                      <button
                        className="add"
                        onClick={() => create(c.status, c.id)}
                        title={'Adicionar tarefa em ' + c.name}
                      >
                        <Plus size={14} />
                        Adicionar tarefa
                      </button>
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
          {menuPanel === 'move' ? (
            <>
              <small className="menu-group">Mover para</small>
              {p.columns
                .filter((c) => c.id !== (menu.task.columnId || menu.task.status))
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
              <small className="menu-group">Prioridade</small>
              {Object.entries(priorities)
                .filter(([key]) => key !== menu.task.priority)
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
