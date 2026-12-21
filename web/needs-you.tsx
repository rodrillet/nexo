import { useState } from 'react'
import { Bell, Check } from './icons'
import { useWorkspace } from './controls'
import { requested } from './task-card'
import { titleKey, type Run } from './ui'
import type { Project, Task } from '../server/types'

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
