import { useState } from 'react'
import { Bell, Check, ChevronRight, Clock3 as Clock } from './icons'
import { useWorkspace } from './controls'
import { requested } from './task-card'
import { titleKey, type Run } from './ui'
import type { Project, Session, Task } from '../server/types'
import type { GitEvent } from '../server/github-events'

/**
 * Faixa no topo do quadro com os pedidos de intervenção deste perfil.
 * É só uma vista: a tarefa continua na etapa em que está.
 */
export function NeedsYou({
  p,
  tasks,
  run,
  open,
  actor,
}: {
  p: Project
  tasks: Task[]
  run: Run
  open: (t: Task) => void
  actor: string
}) {
  const { desktopId } = useWorkspace()
  const pending = tasks.filter((t) => requested(t, desktopId))
  if (!pending.length) return null
  return (
    <section className="needs-you" id="needs-you" aria-label="Precisa de você">
      <h3>
        <Bell size={15} />
        Precisa de você
        <span>{pending.length}</span>
      </h3>
      <ul>
        {pending.map((t) => (
          <Request key={t.id} {...{ p, t, run, open, actor }} />
        ))}
      </ul>
    </section>
  )
}

const hour = 3600_000
/**
 * Tarefas paradas, pelos mesmos critérios do brief dos agentes: em andamento sem
 * sessão viva há 30 minutos ou sem atualização há 4 horas, e em revisão sem
 * movimento há 24 horas (com aviso quando não há pull request vinculado).
 */
export function stalledRows(tasks: Task[], sessions: Session[], git: GitEvent[], now = Date.now()) {
  return tasks.flatMap((t) => {
    if (t.intervention || t.handoffPending || (t.status !== 'doing' && t.status !== 'review')) return []
    const runs = sessions.filter((s) => s.taskId === t.id)
    const idle = now - Date.parse(t.updatedAt)
    const seen = Math.max(Date.parse(t.updatedAt), ...runs.map((s) => Date.parse(s.lastSeenAt)))
    const why =
      t.status === 'doing'
        ? !runs.some((s) => s.active) && now - seen > hour / 2
          ? 'sem sessão ativa'
          : idle > 4 * hour
            ? 'sem atualização'
            : ''
        : idle > 24 * hour
          ? git.some((e) => e.taskId === t.id && e.kind === 'pr')
            ? 'em revisão'
            : 'em revisão sem pull request'
          : ''
    return why ? [{ t, why, hours: Math.max(1, Math.round((now - seen) / hour)) }] : []
  })
}
export function Stalled({ p, tasks, open }: { p: Project; tasks: Task[]; open: (t: Task) => void }) {
  const { sessions, git } = useWorkspace()
  const rows = stalledRows(tasks, sessions, git)
  if (!rows.length) return null
  const span = (h: number) => (h < 48 ? h + ' h' : Math.round(h / 24) + ' d')
  return (
    <details className="stalled">
      <summary>
        <ChevronRight size={13} />
        <Clock size={14} />
        {rows.length === 1 ? '1 tarefa parada' : rows.length + ' tarefas paradas'}
      </summary>
      <ul>
        {rows.map(({ t, why, hours }) => (
          <li key={t.id}>
            <button onClick={() => open(t)} title="Abrir a tarefa">
              <small>{titleKey(p, t)}</small>
              <strong>{t.title}</strong>
              <span>
                {t.assignee || 'Sem responsável'} · {why} há {span(hours)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}

function Request({
  p,
  t,
  run,
  open,
  actor,
}: {
  p: Project
  t: Task
  run: Run
  open: (t: Task) => void
  actor: string
}) {
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false)
  const locked = t.locked || p.locked
  const body = text.trim()
  const key = titleKey(p, t)
  return (
    <li>
      <button className="needs-title" onClick={() => open(t)} title="Abrir a tarefa">
        <small>{key}</small>
        <strong>{t.title}</strong>
      </button>
      <p>{t.intervention}</p>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            // A resposta fica como comentário da tarefa antes de o pedido sair da faixa.
            if (
              body &&
              !(await run(
                'add_note',
                { taskId: t.id, author: actor, body, kind: 'comment' },
                undefined,
                false,
              ))
            )
              return
            await run(
              'update_task',
              { taskId: t.id, version: t.version, actor, intervention: null },
              'Solicitação resolvida',
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        <input
          value={text}
          disabled={locked}
          placeholder={locked ? 'Tarefa bloqueada' : 'Responder (opcional)'}
          aria-label={'Responder ' + key}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="btn"
          disabled={busy || locked}
          aria-label={(body ? 'Responder e resolver ' : 'Resolver ') + key}
        >
          <Check />
          {body ? 'Responder e resolver' : 'Resolver'}
        </button>
      </form>
    </li>
  )
}
