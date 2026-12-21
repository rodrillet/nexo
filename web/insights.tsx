import { useEffect, useId, useMemo, useState, useLayoutEffect, useRef } from 'react'
import {
  Activity as Pulse,
  ArrowRight,
  ArrowRightLeft,
  CalendarClock,
  ChartArea,
  ChartColumn,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  CirclePlus,
  ClipboardList,
  Clock3,
  FileSearch,
  Filter,
  GitBranch,
  History,
  MessageSquare,
  Search,
  Timer,
  UsersRound,
  Workflow,
  X,
  type NexoIcon,
} from './icons'
import { stages, type Project, type Task, type Activity } from '../server/types'
import { Select, useWorkspace, saveFile, csv } from './controls'
import { Logo, Status, date, stageNames, titleKey, today, github, zone, fold, call, type Metrics } from './ui'
import { breakdown, estimate, tokens, total, usd } from './usage'
import './insights.css'

type Shared = { p: Project; tasks: Task[]; open: (id: string) => void }
type FeedProps = Shared & { data: Activity[] }
type StatsProps = Shared & { fail: (s: string) => void }
const isoFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
const clock = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: zone })
const iso = (stamp: string) => isoFormatter.format(new Date(stamp))
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
const format = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })

const activityTypes: { label: string; icon: NexoIcon; color: string; match: RegExp }[] = [
  {
    label: 'GitHub',
    icon: GitBranch,
    color: 'blue',
    match: /^(vinculou|atualizou) (commit|PR|issue|comentário em #)|^sincronizou/i,
  },
  { label: 'Criação', icon: CirclePlus, color: 'blue', match: /^(criou|planejou|cadastrou)/i },
  {
    label: 'Execução',
    icon: Clock3,
    color: 'yellow',
    match: /^(iniciou|assumiu|retomou)|para Em andamento$/i,
  },
  { label: 'Revisão', icon: FileSearch, color: 'accent', match: /revisão/i },
  { label: 'Conclusão', icon: CircleCheck, color: 'green', match: /^concluiu|para Concluído$/i },
  { label: 'Discussão', icon: MessageSquare, color: 'pink', match: /^comentou|análise/i },
  { label: 'Contexto', icon: Workflow, color: 'teal', match: /contexto/i },
  { label: 'Outras mudanças', icon: ArrowRightLeft, color: 'muted', match: /.*/ },
]

const byLabel = (label: string) => activityTypes.find((k) => k.label === label)!
/** Classifica pelo dado estruturado; o texto só decide eventos antigos sem eventKind. */
function classify(a: Activity) {
  if (a.actor === 'GitHub') return activityTypes[0]
  if (a.toStatus === 'done') return byLabel('Conclusão')
  if (a.toStatus === 'review') return byLabel('Revisão')
  if (a.toStatus === 'doing' || a.eventKind === 'claim' || a.eventKind === 'resume')
    return byLabel('Execução')
  if (a.eventKind === 'create') return byLabel('Criação')
  if (a.eventKind === 'note') return byLabel('Discussão')
  if (a.eventKind && a.eventKind !== 'update') return byLabel('Outras mudanças')
  return activityTypes.find((k) => k.match.test(a.action))!
}

export function Timeline(props: FeedProps) {
  return <Feed key={props.p.id} {...props} />
}

function Feed({ data: recent, tasks, p, open }: FeedProps) {
  const { sessions } = useWorkspace()
  // O snapshot traz os 100 eventos mais recentes; o resto vem por páginas.
  const [older, setOlder] = useState<Activity[]>([])
  const [more, setMore] = useState<{ at: string; id: string } | null | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const data = useMemo(() => {
    const seen = new Set(recent.map((a) => a.id))
    return [...recent, ...older.filter((a) => !seen.has(a.id))]
  }, [recent, older])
  const own = recent.filter((a) => a.projectId === p.id)
  const cursor =
    more === undefined
      ? own.length >= 100
        ? { at: own[own.length - 1].createdAt, id: own[own.length - 1].id }
        : null
      : more
  async function loadMore() {
    if (!cursor || loading) return
    setLoading(true)
    try {
      const page = await call<{ items: Activity[]; next: { at: string; id: string } | null }>(
        'activity_page',
        {
          projectId: p.id,
          cursor,
        },
      )
      setOlder((prev) => [...prev, ...page.items])
      setMore(page.next)
    } finally {
      setLoading(false)
    }
  }
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const [actor, setActor] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [actor, type, query])
  const day = today()
  const needle = fold(query.trim())
  const rows = useMemo(() => {
    const byId = new Map(tasks.map((t) => [t.id, t]))
    const bySession = new Map(sessions.map((s) => [s.id, s]))
    return data
      .filter((a) => a.projectId === p.id)
      .map((a) => {
        const task = a.taskId ? byId.get(a.taskId) : undefined
        const session = a.sessionId ? bySession.get(a.sessionId) : undefined
        const kind = classify(a)
        const taskKey = task ? titleKey(p, task) : ''
        const sessionKey = session?.externalId || a.sessionId
        const action = task
          ? a.action.replace(new RegExp(`${p.key}-0*${task.number}\\b`, 'i'), taskKey)
          : a.action
        const haystack = fold(
          [
            a.actor,
            a.action,
            action,
            taskKey,
            task?.title,
            session?.agent,
            session?.client,
            sessionKey,
            a.sessionId,
            kind.label,
          ].join(' '),
        )
        return { a, kind, task, taskKey, action, session, sessionKey, haystack, day: iso(a.createdAt) }
      })
      .sort((a, b) => Date.parse(b.a.createdAt) - Date.parse(a.a.createdAt))
  }, [data, p, tasks, sessions])
  const actors = [...new Set(rows.map((row) => row.a.actor))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const visible = rows.filter(
    (r) => (!actor || actor === r.a.actor) && (!type || type === r.kind.label) && r.haystack.includes(needle),
  )
  const grouped = new Map<string, typeof rows>()
  for (const row of visible) {
    if (!grouped.has(row.day)) grouped.set(row.day, [])
    grouped.get(row.day)!.push(row)
  }
  const week = Array.from({ length: 7 }, (_, i) => shift(day, i - 6)).map((key) => ({
    key,
    count: grouped.get(key)?.length ?? 0,
  }))
  const peak = Math.max(1, ...week.map((x) => x.count))
  const filtered = !!(actor || needle || type)
  const breakdown = activityTypes
    .map((kind) => ({ ...kind, count: visible.filter((row) => row.kind === kind).length }))
    .filter((k) => k.count)
  const people = actors
    .map((name) => ({ name, count: visible.filter((row) => row.a.actor === name).length }))
    .filter((a) => a.count)
    .sort((a, b) => b.count - a.count)

  function reset() {
    setActor('')
    setType('')
    setQuery('')
  }
  return (
    <div className="insights page" ref={scroll}>
      <div className="in-filters">
        <label className="in-search">
          <Search size={16} />
          <input
            aria-label="Buscar atividade"
            placeholder="Buscar atividade…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
            }}
          />
          {query && (
            <button className="icon tiny" aria-label="Limpar busca" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <Select
          label="Tipo de atividade"
          value={type}
          onChange={setType}
          items={[
            { value: '', label: 'Todos os tipos', icon: <Filter size={15} /> },
            ...activityTypes.map(({ label, icon: Icon, color }) => ({
              label,
              value: label,
              icon: <Icon color={'var(--' + color + ')'} size={15} />,
            })),
          ]}
        />
        <Select
          label="Autor da atividade"
          value={actor}
          onChange={setActor}
          items={[
            { value: '', label: 'Todos os autores', icon: <UsersRound size={16} /> },
            ...actors.map((name) => ({
              label: name,
              value: name,
              icon: name === 'GitHub' ? github(17) : <Logo name={name} size={18} />,
            })),
          ]}
        />
        {filtered && (
          <button className="icon" title="Limpar filtros" aria-label="Limpar filtros" onClick={reset}>
            <X size={15} />
          </button>
        )}
        <small role="status">
          {filtered ? visible.length + ' de ' : ''}
          {rows.length + (rows.length === 1 ? ' evento' : ' eventos') + (cursor ? ' recentes' : '')}
        </small>
        <button
          className="btn"
          disabled={!visible.length}
          onClick={() =>
            saveFile(
              'atividade-' + p.key.toLowerCase() + '-' + day + '.csv',
              csv([
                ['Data', 'Autor', 'Tipo', 'Tarefa', 'Ação'],
                ...visible.map((r) => [r.a.createdAt, r.a.actor, r.kind.label, r.taskKey, r.action]),
              ]),
            )
          }
        >
          Exportar CSV
        </button>
      </div>
      {!!visible.length && (
        <div className="in-feed-layout">
          <div>
            {Array.from(grouped, ([key, entries]) => {
              const relative = key === day ? 'Hoje' : key === shift(day, -1) ? 'Ontem' : null
              const label = date(key, key.slice(0, 4) !== day.slice(0, 4))
              return (
                <section id={'activity-' + key} className="in-day" key={key}>
                  <h2>
                    {relative || label}
                    {relative && <small>{label}</small>}
                  </h2>
                  <ol>
                    {entries.map(({ a, kind, task, taskKey, action, session, sessionKey }) => {
                      const Glyph = kind.icon
                      const [verb, detail] = taskKey ? action.split(taskKey) : [action]
                      const Entry = task ? 'button' : 'div'
                      return (
                        <li key={a.id}>
                          <time
                            dateTime={a.createdAt}
                            title={new Date(a.createdAt).toLocaleString('pt-BR', { timeZone: zone })}
                          >
                            {clock.format(new Date(a.createdAt))}
                          </time>
                          <span
                            className="in-glyph"
                            title={kind.label}
                            style={{ color: `var(--${kind.color})` }}
                          >
                            <Glyph size={16} />
                          </span>
                          <Entry className="in-record" onClick={task ? () => open(task.id) : undefined}>
                            {a.actor === 'GitHub' ? github(25) : <Logo name={a.actor} size={28} />}
                            <span className="in-story">
                              <span>
                                <strong>{a.actor}</strong> {verb}
                                {task && <code>{taskKey}</code>}
                                {detail}
                              </span>
                              {task && (
                                <span className="in-line" title={task.title}>
                                  {task.title}
                                </span>
                              )}
                            </span>
                            {sessionKey && (
                              <span
                                className="in-session"
                                title={[session?.client, session?.externalId, a.sessionId]
                                  .filter(Boolean)
                                  .join(' · ')}
                              >
                                <Workflow size={14} />
                                Sessão <code>{sessionKey.slice(0, 8)}</code>
                              </span>
                            )}
                            {task && <ChevronRight className="in-next" size={15} />}
                          </Entry>
                        </li>
                      )
                    })}
                  </ol>
                </section>
              )
            })}
            {cursor && (
              <button className="btn in-more" disabled={loading} onClick={() => void loadMore()}>
                {loading ? 'Carregando…' : 'Carregar eventos anteriores'}
              </button>
            )}
          </div>
          <section className="in-breakdown" aria-label="Resumo da atividade">
            <h2>Últimos 7 dias</h2>
            <small>Entre os eventos carregados</small>
            <div className="in-week">
              {week.map((d) => (
                <button
                  key={d.key}
                  disabled={!d.count}
                  aria-label={date(d.key) + ', ' + d.count + ' eventos'}
                  title={date(d.key) + ' · ' + d.count}
                  onClick={() =>
                    document.getElementById('activity-' + d.key)?.scrollIntoView({ block: 'start' })
                  }
                >
                  <span style={{ height: (d.count * 50) / peak + 'px' }} />
                  <small>{d.key.slice(-2)}</small>
                </button>
              ))}
            </div>
            <h2>Eventos por tipo</h2>
            <div className="in-segments" aria-hidden="true">
              {breakdown.map((k) => (
                <span key={k.label} style={{ flex: k.count, backgroundColor: 'var(--' + k.color + ')' }} />
              ))}
            </div>
            {breakdown.map(({ label, count, icon: Icon, color }) => (
              <button
                key={label}
                aria-pressed={type === label}
                title={type === label ? 'Remover filtro' : 'Filtrar por ' + label.toLowerCase()}
                onClick={() => setType(type === label ? '' : label)}
              >
                <Icon size={16} color={'var(--' + color + ')'} />
                <span className="in-line">{label}</span>
                <b>{count}</b>
                <small>{Math.round((100 * count) / visible.length)}%</small>
              </button>
            ))}
            <h2>Participantes</h2>
            {people.map(({ name, count }) => (
              <button
                key={name}
                aria-pressed={actor === name}
                title={actor === name ? 'Remover filtro' : 'Filtrar por ' + name}
                onClick={() => setActor(actor === name ? '' : name)}
              >
                {name === 'GitHub' ? github(21) : <Logo name={name} size={21} />}
                <span className="in-line">{name}</span>
                <b>{count}</b>
                <small>{count === 1 ? 'evento' : 'eventos'}</small>
              </button>
            ))}
          </section>
        </div>
      )}
      {!visible.length && (
        <div className="in-empty">
          <History size={24} />
          <h2>{filtered ? 'Nenhum evento encontrado' : 'Histórico do projeto'}</h2>
          {filtered ? (
            <button className="btn" onClick={reset}>
              Limpar filtros
            </button>
          ) : (
            <p>Criações e alterações de tarefas aparecerão aqui.</p>
          )}
        </div>
      )}
    </div>
  )
}
type Point = { key: string; count: number; total: number; created: number; opened: number }
function Deliveries({
  series,
  period,
  choose,
}: {
  series: Point[]
  period: number
  choose: (n: number) => void
}) {
  const [daily, setDaily] = useState(false)
  const [cursor, setCursor] = useState<number>()
  const id = useId()
  const selected = cursor === undefined ? undefined : series[cursor]
  const max = Math.max(
    1,
    ...series.map((d) => (daily ? Math.max(d.count, d.created) : Math.max(d.total, d.opened))),
  )
  const step = Math.ceil(max / 4)
  const ceiling = step * Math.min(4, Math.max(2, Math.ceil(max / step)))
  const ticks = Array.from({ length: ceiling / step + 1 }, (_, i) => i * step)
  const total = series[period - 1].total
  const x = (i: number) => ((i + 0.5) / period) * 100
  const y = (count: number) => 100 - (count / ceiling) * 100
  const opened = series[period - 1].opened
  const pathFor = (field: 'total' | 'opened') =>
    series
      .map((d, i) => {
        const Y = y(d[field]),
          X = x(i) * 10
        if (!i) return 'M' + X + ',' + Y
        const mid = (x(i - 1) + x(i)) * 5
        return 'C' + mid + ',' + y(series[i - 1][field]) + ' ' + mid + ',' + Y + ' ' + X + ',' + Y
      })
      .join(' ')
  const coords = pathFor('total')
  const describe = (d: Point) =>
    date(d.key) +
    ', ' +
    d.count +
    (d.count === 1 ? ' entrega' : ' entregas') +
    ' no dia, ' +
    d.total +
    ' no período até a data, ' +
    d.created +
    ' criadas no dia'
  return (
    <section className="in-evolution">
      <div className="in-head">
        <div className="in-mode">
          <h2>Entregas</h2>
          <button
            className="icon tiny"
            aria-label="Acumulado"
            title="Acumulado"
            aria-pressed={!daily}
            onClick={() => setDaily(false)}
          >
            <ChartArea size={16} />
          </button>
          <button
            className="icon tiny"
            aria-label="Por dia"
            title="Por dia"
            aria-pressed={daily}
            onClick={() => setDaily(true)}
          >
            <ChartColumn size={16} />
          </button>
        </div>
        <div className="switch" aria-label="Período de entregas" role="group">
          {[7, 14, 30].map((n) => (
            <button
              key={n}
              className={n === period ? 'chosen' : ''}
              aria-pressed={n === period}
              onClick={() => {
                setCursor(undefined)
                choose(n)
              }}
            >
              {n} dias
            </button>
          ))}
        </div>
      </div>
      <div className="in-legend">
        <i style={{ background: 'var(--accent)' }} />
        <b>
          {total} {total === 1 ? 'concluída' : 'concluídas'}
        </b>
        <i style={{ background: 'var(--teal)' }} />
        <b>
          {opened} {opened === 1 ? 'criada' : 'criadas'}
        </b>
        <span>{(total / period).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} entregas/dia</span>
      </div>
      <div className="in-axis">
        <div
          className="in-plot"
          role="slider"
          aria-label="Entregas por data"
          tabIndex={0}
          aria-valuemin={1}
          aria-valuemax={period}
          aria-valuenow={(cursor ?? period - 1) + 1}
          aria-valuetext={describe(selected ?? series[period - 1])}
          onFocus={() => setCursor((i) => i ?? period - 1)}
          onBlur={() => setCursor(undefined)}
          onKeyDown={(e) => {
            const actions: Record<string, number> = {
              ArrowLeft: -1,
              ArrowRight: 1,
              ArrowDown: -1,
              ArrowUp: 1,
              Home: -period,
              End: period,
            }
            if (!Object.hasOwn(actions, e.key)) return
            e.preventDefault()
            setCursor(Math.max(0, Math.min(period - 1, (cursor ?? period - 1) + actions[e.key])))
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            setCursor(
              Math.min(period - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * period))),
            )
          }}
          onPointerLeave={() => setCursor(undefined)}
        >
          {ticks.map((n) => (
            <span key={n} className="in-rule" style={{ top: y(n) + '%' }}>
              <span>{n}</span>
            </span>
          ))}
          <svg
            viewBox="0 0 1000 100"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--primary)" stopOpacity=".26" />
                <stop offset="100%" stopColor="var(--primary)" stopOpacity=".025" />
              </linearGradient>
            </defs>
            {daily ? (
              series.map((d, i) => (
                <g key={d.key}>
                  <rect
                    x={x(i) * 10 - 330 / period}
                    y={y(d.created)}
                    width={300 / period}
                    height={100 - y(d.created)}
                    rx="3"
                    ry="1.5"
                    fill="var(--teal)"
                  />
                  <rect
                    x={x(i) * 10 + 30 / period}
                    y={y(d.count)}
                    width={300 / period}
                    height={100 - y(d.count)}
                    rx="3"
                    ry="1.5"
                    fill="var(--accent)"
                  />
                </g>
              ))
            ) : (
              <>
                <path
                  d={coords + ' L' + x(period - 1) * 10 + ',100 L' + x(0) * 10 + ',100 Z'}
                  fill={'url(#' + id + ')'}
                />
                {opened > 0 && (
                  <path
                    d={pathFor('opened')}
                    fill="none"
                    stroke="var(--teal)"
                    strokeDasharray="5 4"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                <path
                  d={coords}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="2.4"
                  vectorEffect="non-scaling-stroke"
                  strokeLinecap="round"
                />
              </>
            )}
          </svg>
          {!daily &&
            series.map(
              (d, i) =>
                d.count > 0 && (
                  <span
                    className="in-point"
                    key={d.key}
                    style={{ left: x(i) + '%', top: y(d.total) + '%' }}
                  />
                ),
            )}
          {Array.from({ length: period === 7 ? 7 : 6 }, (_, i) => {
            const idx = Math.round((i * (period - 1)) / (period === 7 ? 6 : 5))
            return (
              <span className="in-tick" key={idx} style={{ left: x(idx) + '%' }}>
                {idx === period - 1 ? 'Hoje' : date(series[idx].key)}
              </span>
            )
          })}
          {!!selected && cursor !== undefined && (
            <>
              <span className="in-guide" style={{ left: x(cursor) + '%' }}>
                <span
                  className="in-point"
                  style={{ top: y(daily ? selected.count : selected.total) + '%' }}
                />
              </span>
              <div className="in-tooltip" style={{ left: `clamp(76px, ${x(cursor)}%, 100% - 76px)` }}>
                <strong>{date(selected.key, true)}</strong>
                <span>
                  Concluídas <b>{selected.count}</b>
                </span>
                <span>
                  Criadas <b>{selected.created}</b>
                </span>
                <span>
                  Concluídas até aqui <b>{selected.total}</b>
                </span>
              </div>
            </>
          )}
          {!total && !opened && !selected && <small className="in-no-data">Nenhuma entrega no período</small>}
        </div>
      </div>
    </section>
  )
}

const hoursText = (hours: number | null | undefined) =>
  hours == null
    ? '—'
    : hours < 1
      ? hours < 1 / 60
        ? '< 1 min'
        : format(hours * 60) + ' min'
      : hours < 48
        ? format(hours) + ' h'
        : format(hours / 24) + ' d'
/** Mediana do ciclo: uma tarefa esquecida não distorce o número como na média. */
function cycle(tasks: Task[]) {
  const spans = tasks
    .filter((t) => t.startedAt && t.completedAt)
    .map((t) => Math.max(0, Date.parse(t.completedAt!) - Date.parse(t.startedAt!)) / 3600000)
    .sort((a, b) => a - b)
  if (!spans.length) return '—'
  const mid = spans.length >> 1
  return hoursText(spans.length % 2 ? spans[mid] : (spans[mid - 1] + spans[mid]) / 2)
}

type Person = { name: string | null; tasks: Task[]; done: Task[]; pending: number }
/** Listas por pessoa e prazos; os números agregados vêm de metrics, no servidor. */
function rollup(tasks: Task[], end: string, period: number) {
  const first = shift(end, 1 - period)
  const people = new Map<string | null, Person>()
  const deadlines: Task[] = []
  const status = { todo: 0, doing: 0, review: 0, done: 0 }
  const person = (name: string | null) => {
    if (!people.has(name)) people.set(name, { name, tasks: [], done: [], pending: 0 })
    return people.get(name)!
  }
  for (const task of tasks) {
    status[task.status]++
    if (task.status !== 'done') {
      const row = person(task.assignee)
      row.tasks.push(task)
      row.pending++
      if (task.dueDate) deadlines.push(task)
      continue
    }
    // A entrega é de quem era responsável ao concluir, como no servidor.
    const row = person(task.completedBy ?? task.assignee)
    row.tasks.push(task)
    const key = task.completedAt && iso(task.completedAt)
    if (key && key >= first && key <= end) row.done.push(task)
  }
  deadlines.sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
  return {
    deadlines,
    status,
    overdue: deadlines.filter((t) => t.dueDate! < end).length,
    agents: [...people.values()].sort((a, b) => b.done.length - a.done.length || b.pending - a.pending),
  }
}

export function Stats(props: StatsProps) {
  return <Dashboard key={props.p.id} {...props} />
}

function Dashboard({ p, tasks, open }: StatsProps) {
  const day = today()
  const { sessions } = useWorkspace()
  const [period, setPeriod] = useState(14)
  const [onlyLate, setOnlyLate] = useState(false)
  const { deadlines, status, overdue, agents } = useMemo(
    () => rollup(tasks, day, period),
    [tasks, day, period],
  )
  // Fonte única dos números: a mesma consulta que os agentes leem pelo MCP.
  const [m, setM] = useState<Metrics>()
  useEffect(() => {
    let live = true
    call<Metrics>('metrics', { projectId: p.id, timeZone: zone, days: period })
      .then((value) => live && setM(value))
      .catch(() => live && setM(undefined))
    return () => {
      live = false
    }
  }, [p.id, period, tasks])
  const series = useMemo(() => {
    let total = 0,
      opened = 0
    return (m?.daily ?? []).map((d) => ({
      key: d.date.slice(0, 10),
      count: d.completed,
      total: (total += d.completed),
      created: d.created,
      opened: (opened += d.created),
    }))
  }, [m])
  // Trabalho em curso mais antigo: onde a fila emperra.
  const aging = tasks
    .filter((t) => (t.status === 'doing' || t.status === 'review') && t.startedAt)
    .sort((a, b) => a.startedAt!.localeCompare(b.startedAt!))
    .slice(0, 5)
  const active = new Set(sessions.filter((s) => s.active).map((s) => s.agent))
  const due = onlyLate && overdue ? deadlines.slice(0, overdue) : deadlines
  const percent = (n: number) => Math.round((100 * n) / (tasks.length || 1)) + '%'
  const summary = [
    { label: 'Tarefas', value: tasks.length, icon: ClipboardList },
    { label: 'Conclusão', value: percent(status.done), icon: CircleCheck },
    {
      label: 'Ciclo (mediana)',
      value: m ? hoursText(m.medianCycleHours) : cycle(tasks),
      icon: Timer,
      help: m
        ? 'Mediana do tempo em andamento e em revisão até concluir, em ' +
          m.cycleSample +
          ' tarefas. Retomadas e reaberturas somam só o tempo trabalhado. Média ' +
          hoursText(m.averageCycleHours) +
          '; da criação à conclusão ' +
          hoursText(m.averageLeadHours) +
          '.' +
          (m.doneWithoutStart
            ? ' Fora da conta: ' + m.doneWithoutStart + ' concluídas sem passar por andamento.'
            : '')
        : 'Tempo entre o início da execução e a conclusão.',
    },
    {
      label: 'Em revisão',
      value: hoursText(m?.averageReviewHours),
      icon: FileSearch,
      help: 'Média de tempo por passagem em revisão, a partir das mudanças de etapa registradas.',
    },
    {
      label: 'Bloqueadas',
      value: m?.blocked ?? '—',
      icon: Workflow,
      help: 'Tarefas abertas que esperam dependências não concluídas.',
    },
    {
      label: 'Retrabalho',
      value: m?.rework.returns ?? '—',
      icon: History,
      help: m
        ? 'Voltas para o quadro depois de revisão ou conclusão em ' +
          period +
          ' dias, em ' +
          m.rework.tasks +
          (m.rework.tasks === 1 ? ' tarefa' : ' tarefas') +
          '. Reaberturas de concluídas desde o início: ' +
          m.reopened +
          '.'
        : undefined,
    },
    {
      label: 'Transferências',
      value: m ? m.transfers.handoffs + m.transfers.returns : '—',
      icon: ArrowRightLeft,
      help: m
        ? m.transfers.handoffs +
          ' entregues, ' +
          m.transfers.returns +
          ' devolvidas em ' +
          period +
          ' dias. Espera média até o aceite: ' +
          hoursText(m.transfers.acceptHours) +
          '.'
        : undefined,
    },
    { label: 'Em atraso', value: overdue, icon: CalendarClock },
  ]
  const hours = new Map(m?.agentHours.map((h) => [h.agent, h.hours]))
  if (!tasks.length)
    return (
      <div className="page insights">
        <div className="in-empty">
          <Pulse size={24} />
          <h2>O projeto ainda não tem tarefas</h2>
          <p>Crie a primeira tarefa para acompanhar o progresso.</p>
        </div>
      </div>
    )
  function exportTasks() {
    saveFile(
      'tarefas-' + p.key.toLowerCase() + '-' + today() + '.csv',
      csv([
        [
          'Chave',
          'Título',
          'Etapa',
          'Prioridade',
          'Responsável',
          'Prazo',
          'Etiquetas',
          'Passos',
          'Atualizada',
        ],
        ...tasks.map((t) => [
          titleKey(p, t),
          t.title,
          stageNames[t.status],
          t.priority,
          t.assignee,
          t.dueDate,
          t.labels.join(' '),
          t.steps.filter((s) => s.done).length + '/' + t.steps.length,
          iso(t.updatedAt) + ' ' + clock.format(new Date(t.updatedAt)),
        ]),
      ]),
    )
  }
  return (
    <div className="page insights">
      <div className="in-actions">
        <button className="btn" disabled={!tasks.length} onClick={exportTasks}>
          Exportar tarefas (CSV)
        </button>
      </div>
      <dl className="in-summary">
        {summary.map(({ label, icon: Icon, value, help }) => (
          <div key={label} title={help}>
            <dt>
              <Icon size={16} />
              {label}
            </dt>
            <dd style={{ color: label === 'Em atraso' && overdue ? 'var(--red)' : undefined }}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="in-grid">
        {/* A série vem do servidor; até chegar a nova janela, mantém a anterior. */}
        {series.length > 0 && <Deliveries series={series} period={series.length} choose={setPeriod} />}
        <Distribution p={p} tasks={tasks} />
        {p.repo && (
          <RepositoryHistory key={period} p={p} tasks={tasks} open={open} end={day} period={period} />
        )}
        <section className="in-people">
          <div className="in-head">
            <h2>Por responsável</h2>
            <small>Entregas em {period} dias</small>
          </div>
          <div className="in-agent-head">
            <span>Responsável</span>
            <span>Abertas</span>
            <span>Entregas</span>
            <span>Ciclo (mediana)</span>
          </div>
          {agents.map((a) => (
            <details key={a.name || ''}>
              <summary title="Ver todas as tarefas deste responsável">
                <span>
                  <ChevronRight size={13} />
                  <Logo name={a.name} size={23} />
                  <span className="in-line">{a.name || 'Sem responsável'}</span>
                  {a.name && hours.has(a.name) && (
                    <small title={'Horas de sessão em ' + period + ' dias'}>
                      {hoursText(hours.get(a.name))}
                    </small>
                  )}
                  {a.name && active.has(a.name) && <i title="Sessão ativa" aria-label="Sessão ativa" />}
                </span>
                <span>{a.pending}</span>
                <span>{a.done.length}</span>
                <span>{cycle(a.done)}</span>
              </summary>
              {a.tasks.map((t) => (
                <button type="button" className="in-agent-task" key={t.id} onClick={() => open(t.id)}>
                  <Status value={t.status} />
                  <code>{titleKey(p, t)}</code>
                  <span className="in-line">{t.title}</span>
                  <ArrowRight size={14} />
                </button>
              ))}
            </details>
          ))}
        </section>
        {!!m?.stageHours.sample && (
          <section className="in-runs in-stage-time">
            <div className="in-head">
              <h2>Tempo por etapa</h2>
              <small title="Média de horas por tarefa em cada etapa, pelas passagens já encerradas.">
                Média em {m.stageHours.sample} tarefas
              </small>
            </div>
            {(['todo', 'doing', 'review'] as const).map((stage) => {
              const peak = Math.max(m.stageHours.todo ?? 0, m.stageHours.doing ?? 0, m.stageHours.review ?? 0)
              return (
                <div className="in-stage-row" key={stage}>
                  <span>
                    <Status value={stage} />
                    {stageNames[stage]}
                  </span>
                  <i>
                    <i style={{ width: (peak ? (100 * (m.stageHours[stage] ?? 0)) / peak : 0) + '%' }} />
                  </i>
                  <span>{hoursText(m.stageHours[stage])}</span>
                </div>
              )
            })}
          </section>
        )}
        {!!m?.usageCoverage.sessions && (
          <section className="in-runs">
            <div className="in-head">
              <h2>Execuções</h2>
              <small title="Sessões com duração. Criar ou comentar uma tarefa não conta como execução.">
                {m.usageCoverage.sessions} em {period} dias
              </small>
            </div>
            {(
              [
                ['Agente', m.agentHours.map((r) => ({ ...r, name: r.agent }))],
                ['Origem', m.byOrigin.map((r) => ({ ...r, name: r.origin }))],
                ['Modelo', m.byModel.map((r) => ({ ...r, name: r.model || 'Não informado' }))],
              ] as const
            ).map(([title, rows]) => (
              <div className="in-run-group" key={title}>
                <div className="in-usage-row in-usage-head">
                  <span>{title}</span>
                  <span>Tarefas</span>
                  <span>Execuções</span>
                  <span>Horas</span>
                </div>
                {rows.map((r) => (
                  <div className="in-usage-row" key={r.name}>
                    <span>
                      {title === 'Agente' && <Logo name={r.name} size={18} />}
                      <span className="in-line">{r.name}</span>
                    </span>
                    <span>{r.tasks}</span>
                    <span>{r.sessions}</span>
                    <span>{hoursText(r.hours)}</span>
                  </div>
                ))}
              </div>
            ))}
            <p className="in-note">
              {m.usageCoverage.withUsage} de {m.usageCoverage.sessions} execuções informaram tokens e custo.
              Claude Code e Codex gravam o uso ao fim de cada execução, com os hooks do Nexo instalados.
            </p>
          </section>
        )}
        {!!m?.usage.length && (
          <section className="in-usage">
            <div className="in-head">
              <h2>Tokens e custo</h2>
              <small title={estimate}>Estimativa em {period} dias</small>
            </div>
            <div className="in-usage-row in-usage-head">
              <span>Provedor e modelo</span>
              <span>Tarefas</span>
              <span>Tokens</span>
              <span>Custo</span>
            </div>
            {m.usage.map((u) => (
              <div className="in-usage-row" key={u.provider + u.model} title={breakdown(u)}>
                <span>
                  <strong className="in-line">{u.provider}</strong>
                  <small className="in-line">{u.model}</small>
                </span>
                <span>{u.tasks}</span>
                <span>{tokens(total(u))}</span>
                <span>{usd(u.costUsd)}</span>
              </div>
            ))}
            {m.usageByTask.map((u) => (
              <button className="in-due" key={u.taskId} onClick={() => open(u.taskId)} title={breakdown(u)}>
                <span>
                  <code>{p.key + '-' + u.number}</code>
                  <span className="in-line">{u.title}</span>
                </span>
                <span>
                  {tokens(total(u))} · {usd(u.costUsd)}
                </span>
              </button>
            ))}
          </section>
        )}
        {!!aging.length && (
          <section className="in-deadlines">
            <div className="in-head">
              <h2>Em curso há mais tempo</h2>
              <small>Desde o início da execução</small>
            </div>
            {aging.map((t) => (
              <button className="in-due" key={t.id} onClick={() => open(t.id)} title={t.title}>
                <span>
                  <code>{titleKey(p, t)}</code>
                  <span className="in-line">{t.title}</span>
                </span>
                <time dateTime={t.startedAt!}>
                  {hoursText((Date.now() - Date.parse(t.startedAt!)) / 3600000)}
                </time>
              </button>
            ))}
          </section>
        )}
        <section className="in-deadlines">
          <div className="in-head">
            <h2>Prazos</h2>
            {!!overdue && (
              <button aria-pressed={onlyLate} onClick={() => setOnlyLate(!onlyLate)}>
                {onlyLate ? 'Todos os prazos' : 'Só atrasadas'}
              </button>
            )}
          </div>
          {!due.length && (
            <p>
              <CheckCheck size={16} />
              Nenhuma tarefa aberta com prazo.
            </p>
          )}
          {due.map((t) => {
            const when = t.dueDate!
            return (
              <button className="in-due" key={t.id} onClick={() => open(t.id)} title={t.title}>
                <span>
                  <code>{titleKey(p, t)}</code>
                  <span className="in-line">{t.title}</span>
                </span>
                <time dateTime={when} className={when < day ? 'in-late' : ''} title={date(when, true)}>
                  {when < day && <CalendarClock size={14} />}
                  {when === day
                    ? 'Hoje'
                    : when === shift(day, 1)
                      ? 'Amanhã'
                      : date(when, when.slice(0, 4) !== day.slice(0, 4))}
                </time>
              </button>
            )
          })}
        </section>
      </div>
    </div>
  )
}

function Distribution({ p, tasks }: { p: Project; tasks: Task[] }) {
  const [columns, setColumns] = useState(false)
  const [selected, select] = useState<string>()
  const palette = {
    todo: 'var(--muted)',
    doing: 'var(--yellow)',
    review: 'var(--accent)',
    done: 'var(--green)',
  }
  const groups =
    columns && p.columns?.length
      ? p.columns
      : stages.map((id) => ({ id, name: stageNames[id], status: id, color: palette[id] }))
  const counts = new Map<string, number>()
  for (const t of tasks) {
    const key = columns ? t.columnId || t.status : t.status
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let offset = 0
  const slices = groups.map((g) => {
    const count = counts.get(g.id) ?? 0
    const percentage = (100 * count) / (tasks.length || 1)
    const start = offset
    offset += percentage
    return { ...g, count, percentage, start }
  })
  const focus = slices.find((s) => s.id === selected)
  const custom =
    p.columns?.length &&
    (p.columns.length !== 4 || p.columns.some((c) => c.id !== c.status || c.name !== stageNames[c.status]))
  return (
    <section className="in-stages">
      <div className="in-head">
        <h2>{columns ? 'Tarefas por coluna' : 'Tarefas por etapa'}</h2>
        {custom && (
          <button
            className="in-link"
            onClick={() => {
              select(undefined)
              setColumns(!columns)
            }}
          >
            {columns ? 'Por etapa' : 'Por coluna'}
          </button>
        )}
      </div>
      <div className="in-distribution">
        <div className="in-donut" onMouseLeave={() => select(undefined)}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            {slices
              .filter((s) => s.count)
              .map((s) => {
                const gap = s.percentage === 100 ? 0 : Math.min(0.72, s.percentage * 0.14)
                return (
                  <circle
                    key={s.id}
                    cx="60"
                    cy="60"
                    r="49"
                    stroke={s.color}
                    fill="none"
                    strokeWidth={s.id === selected ? 17 : 14}
                    opacity={!selected || selected === s.id ? 1 : 0.5}
                    pathLength="100"
                    strokeDasharray={`${s.percentage - gap} ${100 - s.percentage + gap}`}
                    strokeDashoffset={-s.start - gap / 2}
                    transform="rotate(-90 60 60)"
                    onMouseEnter={() => select(s.id)}
                  />
                )
              })}
          </svg>
          <span>
            {focus ? focus.count : tasks.length}
            <small>{focus ? Math.round(focus.percentage) + '%' : 'tarefas'}</small>
          </span>
        </div>
        <div className="in-key">
          {slices.map((s) => (
            <div
              key={s.id}
              title={s.name}
              onMouseEnter={() => select(s.id)}
              onMouseLeave={() => select(undefined)}
            >
              <i style={{ backgroundColor: s.color }} />
              <span className="in-line">{s.name}</span>
              <b>{s.count}</b>
              <small>{Math.round(s.percentage)}%</small>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

const eventTypes = [
  { kind: 'commit', label: 'Commits', color: 'accent' },
  { kind: 'pr', label: 'PRs', color: 'green' },
  { kind: 'issue', label: 'Issues', color: 'yellow' },
  { kind: 'comment', label: 'Comentários', color: 'blue' },
] as const
function RepositoryHistory({ p, tasks, open, period, end }: { period: number; end: string } & Shared) {
  const { git } = useWorkspace()
  const [selected, select] = useState<string>()
  const [filter, choose] = useState<string>()
  const [hover, setHover] = useState<string>()
  const dates = Array.from({ length: period }, (_, i) => shift(end, i + 1 - period))
  const byTask = new Map(tasks.map((t) => [t.id, t]))
  // Uma URL pode aparecer em várias tarefas. O gráfico conta o objeto uma única vez.
  const rows = useMemo(() => {
    const unique = new Map<string, { event: (typeof git)[number]; date: string; targets: Set<string> }>()
    for (const event of git) {
      if (!unique.has(event.url))
        unique.set(event.url, { event, date: iso(event.createdAt), targets: new Set() })
      unique.get(event.url)!.targets.add(event.taskId)
    }
    return [...unique.values()].filter((r) => r.date >= shift(end, 1 - period) && r.date <= end)
  }, [git, period, end])
  const daily = dates.map((key) => {
    const group = rows.filter((r) => r.date === key && (!filter || r.event.kind === filter))
    return {
      key,
      counts: eventTypes.map((type) => group.filter((r) => r.event.kind === type.kind).length),
      sum: group.length,
    }
  })
  const peak = Math.max(1, ...daily.map((d) => d.sum))
  const active = daily.find((d) => d.key === (hover || selected))
  const items = rows.filter((r) => (!selected || r.date === selected) && (!filter || r.event.kind === filter))
  const label = (d: (typeof daily)[number]) =>
    date(d.key) + ', ' + eventTypes.map((type, i) => type.label + ' ' + d.counts[i]).join(', ')
  return (
    <>
      <section className="in-repo-history">
        <div className="in-head">
          <h2>{github(17)} GitHub</h2>
          <small title={p.repo || ''} className="in-line">
            {p.repo} · {period} dias
          </small>
        </div>
        <div className="in-marks">
          {eventTypes.map((type, i) => (
            <button
              key={type.kind}
              aria-pressed={filter === type.kind}
              onClick={() => {
                choose(filter === type.kind ? undefined : type.kind)
                select(undefined)
              }}
              style={{ opacity: filter && filter !== type.kind ? 0.65 : 1 }}
            >
              <i style={{ background: 'var(--' + type.color + ')' }} />
              {type.label}
              <b>{active ? active.counts[i] : rows.filter((r) => r.event.kind === type.kind).length}</b>
            </button>
          ))}
        </div>
        <div className="in-activity-bars">
          {daily.map((d, i) => (
            <button
              key={d.key}
              aria-label={label(d)}
              title={label(d)}
              aria-pressed={selected === d.key}
              onClick={() => select(selected === d.key ? undefined : d.key)}
              onMouseEnter={() => setHover(d.key)}
              onFocus={() => setHover(d.key)}
              onBlur={() => setHover(undefined)}
              onMouseLeave={() => setHover(undefined)}
            >
              <span className="in-column">
                {eventTypes.map((type, k) => (
                  <i
                    key={type.kind}
                    style={{
                      height: (d.counts[k] * 100) / peak + '%',
                      background: 'var(--' + type.color + ')',
                    }}
                  />
                ))}
              </span>
              {(i === 0 || i === period - 1 || (i % Math.ceil(period / 6) === 0 && period - i >= 3)) && (
                <small>{i === period - 1 ? 'Hoje' : date(d.key)}</small>
              )}
            </button>
          ))}
          {!rows.length && <small className="in-no-data">Sem eventos vinculados nesse período</small>}
        </div>
        <small>
          {active ? label(active) : 'Cada item vinculado conta uma vez, na data de criação no GitHub.'}
        </small>
      </section>
      <section className="in-changes">
        <div className="in-head">
          <h2>{selected ? date(selected) : 'Eventos vinculados'}</h2>
          {selected ? (
            <button className="in-link" onClick={() => select(undefined)}>
              Todas as datas
            </button>
          ) : (
            <small>{items.length}</small>
          )}
        </div>
        <div className="in-scroll">
          {!items.length && (
            <small>Use {p.key}-01 na mensagem de commit, na branch de um PR ou no texto de uma issue.</small>
          )}
          {items.map(({ event: e, targets }) => (
            <div key={e.url}>
              <a href={e.url} target="_blank" rel="noreferrer" title={e.title}>
                <code>{e.ref}</code>
                <span className="in-line">{e.title}</span>
                <ArrowRight size={13} />
              </a>
              <small>
                {date(e.createdAt)} · {e.author}{' '}
                {Array.from(targets, (id) => {
                  const t = byTask.get(id)
                  return (
                    t && (
                      <button className="in-link" key={id} onClick={() => open(id)}>
                        {titleKey(p, t)}
                      </button>
                    )
                  )
                })}
              </small>
            </div>
          ))}
        </div>
      </section>
    </>
  )
}
