import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight } from './icons'
import { useWorkspace } from './controls'
import { Logo, titleKey } from './ui'
import type { Project, Task } from '../server/types'

const storeKey = 'nexo-agents-live'
const idleKey = 'nexo-agents-idle'
/** Tempo desde o início da sessão, em texto curto. */
function elapsed(from: string, now: number) {
  const minutes = Math.max(1, Math.round((now - Date.parse(from)) / 60000))
  if (minutes < 60) return minutes + ' min'
  const hours = Math.floor(minutes / 60)
  return hours + ' h' + (minutes % 60 ? ' ' + (minutes % 60) + ' min' : '')
}

/**
 * Faixa abaixo do quadro: o que cada agente do projeto faz agora. Vem das
 * sessões e tarefas que o quadro já recebe ao vivo; não há consulta própria.
 */
export function AgentsLive({ p, tasks, open }: { p: Project; tasks: Task[]; open: (t: Task) => void }) {
  const { agents, sessions } = useWorkspace()
  const [shown, setShown] = useState(() => localStorage.getItem(storeKey) !== 'closed')
  const [idleShown, setIdleShown] = useState(() => localStorage.getItem(idleKey) === 'open')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const rows = agents
    .filter((a) => a.projectId === p.id)
    .map((a) => {
      const session = sessions.find((s) => s.active && s.agent === a.name && byId.has(s.taskId))
      // Sem sessão viva, uma tarefa em andamento indica que a conversa caiu ou foi fechada.
      const task = session
        ? byId.get(session.taskId)
        : tasks.find((t) => t.status === 'doing' && t.assignee === a.name && !t.handoffPending)
      const state = session ? 'live' : task ? 'away' : 'idle'
      return { a, session, task, state }
    })
    .sort((x, y) => ['live', 'away', 'idle'].indexOf(x.state) - ['live', 'away', 'idle'].indexOf(y.state))
  if (!rows.length) return null
  const live = rows.filter((r) => r.state === 'live').length
  const toggle = () => {
    localStorage.setItem(storeKey, shown ? 'closed' : 'open')
    setShown(!shown)
  }
  // Ociosos ficam agrupados num resumo; a faixa mostra primeiro quem tem trabalho.
  const idle = rows.filter((r) => r.state === 'idle').length
  const visible = idleShown ? rows : rows.filter((r) => r.state !== 'idle')
  const toggleIdle = () => {
    localStorage.setItem(idleKey, idleShown ? 'closed' : 'open')
    setIdleShown(!idleShown)
  }
  return (
    <section className="agents-live" aria-label="Agentes agora">
      <button className="agents-live-head" aria-expanded={shown} onClick={toggle}>
        {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        Agentes agora
        <span>{live ? live + ' em execução' : 'nenhum em execução'}</span>
      </button>
      {shown && (
        <ul>
          {visible.map(({ a, session, task, state }) => {
            const step = task?.steps.find((s) => !s.done)?.title
            const label = state === 'live' ? 'Em execução' : state === 'away' ? 'Desconectado' : 'Ocioso'
            const details = session
              ? [a.provider, session.model, session.environment].filter(Boolean).join(' · ')
              : a.provider
            const body = (
              <>
                <span className="agents-live-who">
                  <Logo name={a.name} size={22} />
                  <strong>{a.name}</strong>
                  <i className={'agents-live-dot ' + state} />
                  <small>
                    {label}
                    {session ? ' · ' + elapsed(session.startedAt, now) : ''}
                  </small>
                </span>
                <small className="agents-live-meta">{details}</small>
                {task && (
                  <span className="agents-live-task">
                    <small>{titleKey(p, task)}</small> {task.title}
                  </span>
                )}
                {task && step && <small className="agents-live-step">Etapa · {step}</small>}
              </>
            )
            return (
              <li key={a.id} data-state={state}>
                {task ? (
                  <button onClick={() => open(task)} title={'Abrir ' + titleKey(p, task)}>
                    {body}
                  </button>
                ) : (
                  <div>{body}</div>
                )}
              </li>
            )
          })}
          {idle > 0 && (
            <li className="agents-live-idle">
              <button aria-expanded={idleShown} onClick={toggleIdle}>
                {idleShown ? 'Ocultar ociosos' : '+' + idle + (idle === 1 ? ' ocioso' : ' ociosos')}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  )
}
