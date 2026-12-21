import { useEffect, useRef, useState } from 'react'
import { Bookmark, X } from './icons'
import { useWorkspace } from './controls'
import { date, type Run } from './ui'

/** Regras do projeto: todo agente as recebe no brief ao pegar uma tarefa. */
export function Rules({
  projectId,
  locked,
  run,
  actor,
}: {
  projectId: string
  locked: boolean
  run: Run
  actor: string
}) {
  const { rules } = useWorkspace()
  const [show, setShow] = useState(false),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!show) return
    function away(e: Event) {
      if (!root.current?.contains(e.target as Node)) setShow(false)
    }
    function key(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      setShow(false)
      root.current?.querySelector('button')?.focus()
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [show])
  const body = text.trim()
  async function change(op: 'add_rule' | 'remove_rule', input: object) {
    setBusy(true)
    try {
      return await run(op, { projectId, actor, ...input })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="pop rules-box" ref={root}>
      <button
        className={'btn ' + (show ? 'active' : '')}
        aria-haspopup="dialog"
        aria-expanded={show}
        title="Regras do projeto, entregues a todo agente no brief"
        aria-label={'Regras' + (rules.length ? ' · ' + rules.length : '')}
        onClick={() => setShow(!show)}
      >
        <Bookmark />
        <span>Regras</span>
        {rules.length ? <span className="rules-count">{rules.length}</span> : null}
      </button>
      {show && (
        <div className="menu left rules" role="dialog" aria-label="Regras do projeto">
          <strong>Regras do projeto</strong>
          <p>Todo agente recebe estas regras ao pegar uma tarefa.</p>
          {rules.length > 0 && (
            <ol>
              {rules.map((r) => (
                <li key={r.id}>
                  <span>
                    {r.body}
                    <small>
                      {r.author} · {date(r.createdAt)}
                    </small>
                  </span>
                  <button
                    className="icon tiny"
                    title="Remover regra"
                    aria-label={'Remover regra: ' + r.body}
                    disabled={busy || locked}
                    onClick={() => change('remove_rule', { ruleId: r.id })}
                  >
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ol>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (body && (await change('add_rule', { body }))) setText('')
            }}
          >
            <input
              value={text}
              maxLength={280}
              disabled={locked}
              placeholder={locked ? 'Projeto bloqueado' : 'Nova regra, em uma linha'}
              aria-label="Nova regra"
              onChange={(e) => setText(e.target.value)}
            />
            <button className="btn primary" disabled={!body || busy || locked}>
              Adicionar
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
