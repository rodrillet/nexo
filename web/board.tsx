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
  GitBranch,
  Ellipsis,
  MessageSquare,
  Timer,
  Copy,
  LockKeyhole,
  ClipboardList,
  ChevronDown,
  CalendarDays,
  CircleAlert,
} from './icons'
import type { Task, Stage, Project, Column } from '../server/types'
import {
  Logo,
  Status,
  PriorityIcon,
  Label,
  Metadata,
  Pop,
  Option,
  priorities,
  titleKey,
  date,
  today,
  Empty,
  type Prefs,
  type Run,
  fold,
} from './ui'
import { useWorkspace, copy, Select } from './controls'
import { Confirm, TaskActions } from './management'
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
const requested = (t: Task, id?: string) =>
  !!t.intervention && (!t.interventionMemberId || t.interventionMemberId === id) && t.status !== 'done'
export const needs = (t: Task, actor: string, id?: string) =>
  t.status !== 'done' && (t.intervention ? requested(t, id) : t.assignee === actor)
export function completion(t: Task) {
  if (t.status === 'done') return 100
  if (!t.steps.length) return null
  return Math.round((100 * t.steps.filter((x) => x.done).length) / t.steps.length)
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
  const [moved, O] = useState<{ id: string; columnId: string; status: Task['status']; position: number }>()
  const cards = moved ? tasks.map((t) => (t.id === moved.id ? { ...t, ...moved } : t)) : tasks
  const running = new Map(sessions.filter((s) => s.active).map((s) => [s.taskId, s.agent]))
  const counts = new Map<string, number>()
  for (const e of git) counts.set(e.taskId, (counts.get(e.taskId) || 0) + 1)
  // Modo e colunas recolhidas voltam por projeto ao trocar de quadro ou reabrir o app.
  const layout = prefs.layouts?.[p.id]
  const [view, setView] = useState<'board' | 'list'>(layout?.view ?? 'board'),
    [sort, S] = useState(sorts[0]),
    [priority, P] = useState<string[]>([]),
    [label, L] = useState<string[]>([]),
    [special, F] = useState<string[]>([]),
    [scope, Q] = useState(''),
    [filter, H] = useState(false)
  const [moving, M] = useState<Task>(),
    [hover, U] = useState(''),
    [collapsed, setCollapsed] = useState<string[]>(layout?.collapsed ?? []),
    [menu, setMenu] = useState<{ task: Task; x: number; y: number }>(),
    [menuPanel, setMenuPanel] = useState<'main' | 'move'>('main'),
    [remove, R] = useState<Task>()
  const remember = (next: { view?: 'board' | 'list'; collapsed?: string[] }) =>
    void save({
      layouts: {
        ...prefs.layouts,
        [p.id]: { view: next.view ?? view, collapsed: next.collapsed ?? collapsed },
      },
    })
  const V = (next: 'board' | 'list') => {
    setView(next)
    remember({ view: next })
  }
  const C = (next: string[]) => {
    setCollapsed(next)
    remember({ collapsed: next })
  }
  const A = (next?: { task: Task; x: number; y: number }) => {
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
    P([])
    L([])
    F([])
    Q('')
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
    M(undefined)
    U('')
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
    O({ id: t.id, columnId: c.id, status: c.status, position })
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
    }).finally(() => O(undefined))
  }
  useEffect(() => {
    if (!filter) return
    function dismiss(e: Event) {
      if (e.target instanceof Element && e.target.closest('.ctx,.filter-box')) return
      H(false)
      A(undefined)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        H(false)
        A(undefined)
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
    A({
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
          <button className={view === 'board' ? 'chosen' : ''} onClick={() => V('board')}>
            <Columns3 />
            Kanban
          </button>
          <button className={view === 'list' ? 'chosen' : ''} onClick={() => V('list')}>
            <List />
            Lista
          </button>
        </div>
        <div className="totals">
          {scopes.map(([key, text, match]) => (
            <button
              key={key}
              className={scope === key ? 'on' : ''}
              aria-pressed={scope === key}
              title={'Filtrar · ' + text}
              onClick={() => Q(scope === key ? '' : key)}
            >
              <i className={key} />
              <b>{tasks.filter(match).length}</b>
              {text}
            </button>
          ))}
        </div>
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
            onClick={() => H(!filter)}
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
                  ['Prioridade', Object.keys(priorities), priority, P],
                  ['Situação', toggles, special, F],
                  ['Badges', labels, label, L],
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
                      P(preset.priority)
                      L(preset.label)
                      F(current(preset.special))
                      Q(preset.scope)
                      S(preset.sort)
                      setAgent(preset.agent)
                      H(false)
                    }}
                  >
                    Aplicar salvo
                  </button>
                )}
              </div>
              <button className="btn primary" onClick={() => H(false)}>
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
            <Option key={s} active={sort === s} action={() => S(s)}>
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
      {filtered.length === 0 && tasks.length > 0 ? (
        <Empty title="Nenhuma tarefa com esses filtros">
          <button className="btn" onClick={clear}>
            Limpar filtros
          </button>
        </Empty>
      ) : (
        <div className={'board-scroll ' + view} style={{ '--lanes': p.columns.length } as CSSProperties}>
          {view === 'list' && (
            <div className="list-header">
              {['Chave', 'Tarefa', 'Prioridade', 'Responsável', 'Criada em', 'Prazo'].map((v) => (
                <span key={v}>{v}</span>
              ))}
            </div>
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
                  U(target(c.id, e.clientY, e.currentTarget))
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
                    onClick={() => C(toggle(collapsed, c.id))}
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
                    {items.map((t) => {
                      const key = titleKey(p, t),
                        last = running.get(t.id) || t.lastAgent,
                        percent = completion(t),
                        isList = view === 'list'
                      const note = noteCounts[t.id] || 0
                      return (
                        <div className="slot" key={t.id}>
                          <button
                            data-card={t.id}
                            draggable={!t.locked && !p.locked}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/plain', t.id)
                              e.dataTransfer.effectAllowed = 'move'
                              M(t)
                            }}
                            onDragEnd={() => {
                              M(undefined)
                              U('')
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              show(t, e.clientX, e.clientY)
                            }}
                            onClick={(e) => {
                              // ⌘ ou Shift seleciona para operações em lote; clique simples abre.
                              if (e.metaKey || e.ctrlKey || e.shiftKey) {
                                e.preventDefault()
                                pickCard(t.id, e.shiftKey)
                              } else open(t)
                            }}
                            aria-pressed={picked.includes(t.id) || undefined}
                            style={{ '--tone': t.color || c.color } as CSSProperties}
                            className={[
                              'task',
                              picked.includes(t.id) ? 'picked' : '',
                              moving?.id === t.id ? 'moving' : '',
                              hover === t.id ? 'before' : '',
                              t.status === 'done' ? 'finished' : '',
                            ].join(' ')}
                          >
                            <div className="task-top">
                              <code>{key}</code>
                              {t.handoffPending && (
                                <span
                                  className="pending-transfer"
                                  title={
                                    'Aguardando aceite de ' + t.assignee + ' · Enviada por ' + t.handoffFrom
                                  }
                                >
                                  <ArrowRightLeft size={13} />
                                  {!isList && 'Aceite'}
                                </span>
                              )}
                              {bookmarks.includes(t.id) && <Bookmark size={12} className="attention" />}
                              {t.locked && <LockKeyhole size={12} />}
                              {!isList && t.intervention && (
                                <span
                                  className="attention"
                                  title={
                                    (requested(t, desktopId)
                                      ? 'Precisa de você'
                                      : 'Para ' +
                                        (recipients.find((r) => r.id === t.interventionMemberId)?.name ||
                                          'perfil indisponível')) +
                                    ' · ' +
                                    t.intervention
                                  }
                                >
                                  <CircleAlert size={14} />
                                </span>
                              )}
                              {!isList && t.timerStartedAt && <Timer className="done" size={13} />}
                            </div>
                            <span
                              className="card-priority"
                              title={'Prioridade ' + priorities[t.priority].toLowerCase()}
                            >
                              <PriorityIcon value={t.priority} />
                              {priorities[t.priority]}
                            </span>
                            <span className="task-title" title={t.title}>
                              {t.title}
                            </span>
                            {!isList && (
                              <div className="card-info">
                                {t.labels.length > 0 && (
                                  <span className="tags">
                                    <Label text={t.labels[0]} />
                                    {t.labels.length > 1 && (
                                      <small title={t.labels.slice(1).join(' · ')}>
                                        +{t.labels.length - 1}
                                      </small>
                                    )}
                                  </span>
                                )}
                                {percent !== null && (
                                  <small
                                    className="step-ratio"
                                    title={
                                      t.steps.length
                                        ? t.steps.filter((x) => x.done).length +
                                          ' de ' +
                                          t.steps.length +
                                          ' etapas concluídas'
                                        : 'Tarefa concluída'
                                    }
                                  >
                                    <i>
                                      <i style={{ width: percent + '%' }} />
                                    </i>
                                    {percent}%
                                  </small>
                                )}
                                {counts.has(t.id) && (
                                  <small title="Eventos do GitHub">
                                    <GitBranch size={12} />
                                    {counts.get(t.id)}
                                  </small>
                                )}
                                {note > 0 && (
                                  <small title="Comentários e análises">
                                    <MessageSquare size={12} />
                                    {note}
                                  </small>
                                )}
                                <small className="birth" title={'Criada em ' + date(t.createdAt, true)}>
                                  {date(t.createdAt)}
                                </small>
                              </div>
                            )}
                            {isList && <small className="list-date">{date(t.createdAt, true)}</small>}
                            <div className="task-assignee">
                              <Logo name={t.assignee} size={19} />
                              <span>{t.assignee || 'Sem responsável'}</span>
                              {last && last !== t.assignee && (
                                <span
                                  className="last-agent"
                                  title={(running.has(t.id) ? 'Em execução · ' : 'Último agente · ') + last}
                                >
                                  <Logo name={last} size={18} />
                                </span>
                              )}
                              {running.has(t.id) && <i className="running" title={'Em execução · ' + last} />}
                            </div>
                            {isList ? (
                              <Metadata t={t} notes={note} />
                            ) : (
                              <div className="metadata">
                                {t.elapsedSeconds > 0 && <Timer size={12} />}{' '}
                                {t.dueDate && (
                                  <span
                                    className={late(t) ? 'overdue' : ''}
                                    title={'Prazo · ' + date(t.dueDate, true)}
                                  >
                                    <CalendarDays size={12} />
                                    {date(t.dueDate)}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                          <button
                            aria-label={'Ações de ' + key}
                            title="Ações da tarefa · também com clique direito"
                            className="icon tiny context-open"
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect()
                              show(t, r.right - 224, r.bottom + 4)
                            }}
                          >
                            <Ellipsis />
                          </button>
                        </div>
                      )
                    })}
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
      {menu && (
        <ContextMenu anchor={menu} close={() => A(undefined)}>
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
                      A(undefined)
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
                      A(undefined)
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
                  A(undefined)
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
                  A(undefined)
                }}
              >
                <Copy size={15} />
                Copiar chave
              </button>
              <button
                className="option"
                onClick={() => {
                  void save({ bookmarks: toggle(bookmarks, menu.task.id) })
                  A(undefined)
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
                  A(undefined)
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
                close={() => A(undefined)}
                remove={() => R(menu.task)}
              />
            </>
          )}
        </ContextMenu>
      )}
      {remove && <Confirm target={remove} run={run} actor={actor} close={() => R(undefined)} />}
    </>
  )
}
