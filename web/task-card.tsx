import type { CSSProperties } from 'react'
import {
  ArrowRightLeft,
  Bookmark,
  CalendarDays,
  CircleAlert,
  Ellipsis,
  GitBranch,
  LockKeyhole,
  MessageSquare,
  Timer,
} from './icons'
import type { Project, Task } from '../server/types'
import { Label, Logo, Metadata, PriorityIcon, date, priorities, titleKey } from './ui'

export const requested = (t: Task, id?: string) =>
  !!t.intervention && (!t.interventionMemberId || t.interventionMemberId === id) && t.status !== 'done'
export const needs = (t: Task, actor: string, id?: string) =>
  t.status !== 'done' && (t.intervention ? requested(t, id) : t.assignee === actor)
export function completion(t: Task) {
  if (t.status === 'done') return 100
  if (!t.steps.length) return null
  return Math.round((100 * t.steps.filter((x) => x.done).length) / t.steps.length)
}

export interface TaskCardProps {
  t: Task
  p: Project
  /** Cor da etapa, usada quando a tarefa não tem cor própria. */
  tone: string
  isList: boolean
  /** Agente em execução por tarefa. */
  running: Map<string, string>
  notes: number
  /** Eventos do GitHub vinculados; undefined quando não há nenhum. */
  gitEvents: number | undefined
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
  tone,
  isList,
  running,
  notes: note,
  gitEvents,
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
    percent = completion(t)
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
        style={{ '--tone': t.color || tone } as CSSProperties}
        className={[
          'task',
          picked ? 'picked' : '',
          moving ? 'moving' : '',
          landed ? 'landed' : '',
          before ? 'before' : '',
          t.status === 'done' ? 'finished' : '',
        ].join(' ')}
      >
        <div className="task-top">
          <code>{key}</code>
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
            {percent !== null && (
              <small
                className="step-ratio"
                title={
                  t.steps.length
                    ? t.steps.filter((x) => x.done).length + ' de ' + t.steps.length + ' etapas concluídas'
                    : 'Tarefa concluída'
                }
              >
                <i>
                  <i style={{ width: percent + '%' }} />
                </i>
                {percent}%
              </small>
            )}
            {gitEvents !== undefined && (
              <small title="Eventos do GitHub">
                <GitBranch size={12} />
                {gitEvents}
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
              <span className={overdue ? 'overdue' : ''} title={'Prazo · ' + date(t.dueDate, true)}>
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
          onMenu(r.right - 224, r.bottom + 4)
        }}
      >
        <Ellipsis />
      </button>
    </div>
  )
}
