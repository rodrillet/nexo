import type { CSSProperties } from 'react'
import {
  ArrowRightLeft,
  Bookmark,
  CalendarDays,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock3,
  Ellipsis,
  GitBranch,
  GitMerge,
  GitPullRequest,
  ListChecks,
  LockKeyhole,
  MessageSquare,
  Timer,
} from './icons'
import type { Project, Session, Task } from '../server/types'
import { Label, Logo, Metadata, PriorityIcon, ProjectIcon, date, priorities, titleKey } from './ui'

export const requested = (t: Task, id?: string) =>
  !!t.intervention && (!t.interventionMemberId || t.interventionMemberId === id) && t.status !== 'done'
export const needs = (t: Task, actor: string, id?: string) =>
  t.status !== 'done' && (t.intervention ? requested(t, id) : t.assignee === actor)
export function completion(t: Task) {
  if (t.status === 'done') return 100
  if (!t.steps.length) return null
  return Math.round((100 * t.steps.filter((x) => x.done).length) / t.steps.length)
}

/** Um trecho do percurso da tarefa: quem trabalhou nela e em qual app. */
export type Hop = { agent: string; origin?: string; model?: string; live: boolean }
/** Agentes e origens que passaram por cada tarefa, do mais antigo ao mais recente, sem repetir o par. */
export function trails(sessions: Session[]) {
  const map = new Map<string, Hop[]>()
  for (const s of [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const hops = map.get(s.taskId) || [],
      origin = s.environment || s.client || undefined,
      seen = hops.find((h) => h.agent === s.agent && h.origin === origin)
    if (seen) {
      seen.live ||= s.active
      seen.model = s.model || seen.model
    } else hops.push({ agent: s.agent, origin, model: s.model || undefined, live: s.active })
    map.set(s.taskId, hops)
  }
  return map
}
const hopText = (h: Hop) => [h.agent, h.origin].filter(Boolean).join(' · ')
/** Percurso no detalhe da tarefa: cada agente com o app de origem e o modelo. */
export function Trail({ hops }: { hops: Hop[] }) {
  if (!hops.length) return null
  return (
    <ol className="trail" aria-label="Agentes e origens que passaram pela tarefa">
      {hops.map((h, i) => (
        <li key={i} data-live={h.live || undefined} title={h.model || 'Modelo não informado'}>
          <Logo name={h.agent} size={16} />
          <span>{h.agent}</span>
          {h.origin && <small>{h.origin}</small>}
        </li>
      ))}
    </ol>
  )
}

/** Pull request mais recente vinculado à tarefa. */
export type CardPull = { ref: string; state: string; by?: string; checks?: keyof typeof verified }
// Sinal de verificação do PR. "local" vale quando só há testes registrados no corpo do PR.
const verified = {
  pass: ['Verificações passaram', 'green', CircleCheck],
  fail: ['Verificações falharam', 'red', CircleX],
  pending: ['Verificações em andamento', 'amber', Clock3],
  local: ['Testes registrados no PR', 'muted', ListChecks],
} as const
const pulls: Record<string, [label: string, tone: string]> = {
  open: ['PR aberto', 'green'],
  draft: ['PR em rascunho', 'muted'],
  merged: ['PR integrado', 'review'],
  closed: ['PR fechado', 'red'],
}

export type AgentState = 'running' | 'needs' | 'silent'
// Cada estado tem forma própria, além da cor, e um texto para a dica e o leitor de tela.
const agentStates = {
  running: ['Em execução', 'green', undefined],
  needs: ['Aguardando você', 'amber', CircleAlert],
  silent: ['Sem sinal há mais de 30 min', 'muted', Clock3],
} as const
/** Etapas visíveis na trilha: acima de 7, as do meio viram um nó "+N". */
export function trackNodes<T>(steps: T[], max = 7): (T | number)[] {
  if (steps.length <= max) return steps
  const head = Math.ceil((max - 1) / 2),
    tail = max - 1 - head
  return [...steps.slice(0, head), steps.length - head - tail, ...steps.slice(steps.length - tail)]
}

export interface TaskCardProps {
  t: Task
  p: Project
  isList: boolean
  /** Agente em execução por tarefa. */
  running: Map<string, string>
  notes: number
  /** Ambiente da sessão mais recente da tarefa (Orca, Terminal, Claude Desktop). */
  origin?: string
  /** Agentes e origens que já passaram pela tarefa. */
  trail?: Hop[]
  /** Eventos do GitHub vinculados; undefined quando não há nenhum. */
  gitEvents: number | undefined
  pull?: CardPull
  /** Estado da sessão viva: andando, esperando resposta ou sem sinal há mais de 30 minutos. */
  agentState?: AgentState
  /** O detalhe desta tarefa está aberto. */
  opened?: boolean
  bookmarked: boolean
  picked: boolean
  moving: boolean
  /** Cartão recém-solto, à espera da confirmação do servidor. */
  landed?: boolean
  /** Mostra o ponto de soltura antes deste cartão durante o arraste. */
  before: boolean
  overdue: boolean
  desktopId: string | undefined
  recipients: { id: string; name: string }[]
  onDragStart: () => void
  onDragEnd: () => void
  onMenu: (x: number, y: number) => void
  onPick: (range: boolean) => void
  onOpen: () => void
}

/** Cartão de tarefa do quadro e da lista, com o botão de ações ao lado. */
export function TaskCard({
  t,
  p,
  isList,
  running,
  notes: note,
  origin,
  trail = [],
  gitEvents,
  pull,
  agentState,
  opened,
  bookmarked,
  picked,
  moving,
  landed,
  before,
  overdue,
  desktopId,
  recipients,
  onDragStart,
  onDragEnd,
  onMenu,
  onPick,
  onOpen,
}: TaskCardProps) {
  const key = titleKey(p, t),
    last = running.get(t.id) || t.lastAgent,
    done = t.steps.filter((x) => x.done).length,
    live = running.has(t.id),
    pr = pull && (pulls[pull.state] || [pull.state, 'muted']),
    check = pull?.checks && verified[pull.checks],
    Check = check && check[2],
    others = [...new Set(trail.map((h) => h.agent))].filter((a) => a !== t.assignee && a !== last),
    current = t.steps.findIndex((x) => !x.done),
    state = agentStates[agentState ?? 'running'],
    StateIcon = state[2],
    // Linha de prova: o que comprova o trabalho de uma tarefa em revisão ou concluída.
    proof =
      t.status === 'review' || t.status === 'done'
        ? pull
          ? pull.ref + (check ? ' · ' + check[0].toLowerCase() : '')
          : gitEvents
            ? gitEvents + (gitEvents === 1 ? ' evento no GitHub' : ' eventos no GitHub')
            : ''
        : ''
  return (
    <div className="slot">
      <button
        data-card={t.id}
        draggable={!t.locked && !p.locked}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', t.id)
          e.dataTransfer.effectAllowed = 'move'
          onDragStart()
        }}
        onDragEnd={onDragEnd}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onMenu(e.clientX, e.clientY)
        }}
        onClick={(e) => {
          // ⌘ ou Shift seleciona para operações em lote; clique simples abre.
          if (e.metaKey || e.ctrlKey || e.shiftKey) {
            e.preventDefault()
            onPick(e.shiftKey)
          } else onOpen()
        }}
        aria-pressed={picked || undefined}
        data-tone={t.color ? '' : undefined}
        style={t.color ? ({ '--tone': t.color } as CSSProperties) : undefined}
        className={[
          'task',
          picked ? 'picked' : '',
          moving ? 'moving' : '',
          opened ? 'opened' : '',
          landed ? 'landed' : '',
          before ? 'before' : '',
          t.status === 'done' ? 'finished' : '',
        ].join(' ')}
      >
        <div className="task-top">
          <code>
            <ProjectIcon p={p} size={12} />
            {key}
          </code>
          {t.handoffPending && (
            <span
              className="pending-transfer"
              title={'Aguardando aceite de ' + t.assignee + ' · Enviada por ' + t.handoffFrom}
            >
              <ArrowRightLeft size={13} />
              {!isList && 'Aceite'}
            </span>
          )}
          {bookmarked && <Bookmark size={12} className="attention" />}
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
        <span className="card-priority" title={'Prioridade ' + priorities[t.priority].toLowerCase()}>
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
                  <small title={t.labels.slice(1).join(' · ')}>+{t.labels.length - 1}</small>
                )}
              </span>
            )}
            {t.steps.length > 0 && (
              <small
                className={'step-ratio' + (done === t.steps.length ? ' complete' : '')}
                title={done + ' de ' + t.steps.length + ' etapas concluídas'}
              >
                <ListChecks size={13} />
                {done}/{t.steps.length}
                <i>
                  <i style={{ width: (100 * done) / t.steps.length + '%' }} />
                </i>
                {/* Trilha de etapas: aparece com o ponteiro sobre o contador ou com o cartão em foco. */}
                <span className="step-track" aria-hidden>
                  <span className="step-nodes">
                    {trackNodes(t.steps.map((s, i) => ({ ...s, i }))).map((n) =>
                      typeof n === 'number' ? (
                        <b key="more">+{n}</b>
                      ) : (
                        <i key={n.i} className={n.done ? 'done' : n.i === current ? 'current' : ''} />
                      ),
                    )}
                  </span>
                  <span className="step-name">
                    {current < 0
                      ? 'Todas as etapas concluídas'
                      : 'Etapa ' + (current + 1) + ' · ' + t.steps[current].title}
                  </span>
                </span>
              </small>
            )}
            {pull && pr ? (
              <small
                className={'pull ' + pr[1]}
                title={pr[0] + ' · ' + pull.ref + (pull.by ? ' · ' + pull.by : '')}
              >
                {pull.state === 'merged' ? <GitMerge size={13} /> : <GitPullRequest size={13} />}
                {pr[0]}
                {check && Check && (
                  <span
                    className={'pull-checks ' + check[1]}
                    role="img"
                    aria-label={check[0]}
                    title={check[0]}
                  >
                    <Check size={13} />
                  </span>
                )}
              </small>
            ) : (
              gitEvents !== undefined && (
                <small className="git-count" title="Eventos do GitHub">
                  <GitBranch size={13} />
                  {gitEvents}
                </small>
              )
            )}
            {note > 0 && (
              <small className="note-count" title="Comentários e análises">
                <MessageSquare size={13} />
                {note}
              </small>
            )}
          </div>
        )}
        {isList && <small className="list-date">{date(t.createdAt, true)}</small>}
        <div className="task-assignee">
          <Logo name={t.assignee} size={19} />
          <span>{t.assignee || 'Sem responsável'}</span>
          {last && last !== t.assignee && (
            <span className="last-agent" title={(live ? 'Em execução · ' : 'Último agente · ') + last}>
              <Logo name={last} size={18} />
            </span>
          )}
          {!isList && others.length > 0 && (
            <span className="trail-mark" title={'Percurso · ' + trail.map(hopText).join(' → ')}>
              {others.slice(0, 2).map((a) => (
                <Logo key={a} name={a} size={16} />
              ))}
              {others.length > 2 && <small>+{others.length - 2}</small>}
            </span>
          )}
          {!isList && origin && (
            <small className="origin" title={(live ? 'Sessão ativa em ' : 'Última sessão em ') + origin}>
              {origin}
            </small>
          )}
          {(live || agentState === 'needs') &&
            (StateIcon ? (
              <span
                className={'agent-state ' + state[1]}
                role="img"
                aria-label={state[0]}
                title={state[0] + ' · ' + last}
              >
                <StateIcon size={13} />
              </span>
            ) : (
              <i className="running" role="img" aria-label={state[0]} title={state[0] + ' · ' + last} />
            ))}
        </div>
        {isList ? (
          <Metadata t={t} notes={note} />
        ) : (
          <div className="metadata">
            {proof && (
              <span className="proof" title={'Prova do trabalho · ' + proof}>
                {proof}
              </span>
            )}
            {t.elapsedSeconds > 0 && <Timer size={13} />}{' '}
            {t.dueDate && (
              <span className={overdue ? 'overdue' : ''} title={'Prazo · ' + date(t.dueDate, true)}>
                <CalendarDays size={13} />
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
          onMenu(r.right - 224, r.bottom + 4)
        }}
      >
        <Ellipsis />
      </button>
    </div>
  )
}
