import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Project, Task, Note } from '../server/types'
import type { Access } from '../server/access'
import './guest.css'

type Space = { project: Project; tasks: Task[]; notes: Note[]; member: Access }
function Guest() {
  const [key, K] = useState(''),
    [space, S] = useState<Space>(),
    [taskId, T] = useState(''),
    [err, E] = useState(''),
    [busy, B] = useState(false)
  const [mine, filter] = useState(false)
  const [draft, D] = useState(''),
    [title, N] = useState(''),
    [edit, setEdit] = useState<{ title: string; version: number }>()
  async function request(op: string, data: object = {}) {
    const res = await fetch(op, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    const json = await res.json()
    if (!res.ok) {
      if (res.status === 401) {
        S(undefined)
        K('')
        T('')
      }
      throw Error(json.message || 'Sem acesso. Confira seu convite.')
    }
    return json
  }
  async function sync(login = false) {
    try {
      const view = await request(login ? 'login' : 'board')
      S(view)
      if (login) E('')
    } catch (e) {
      E((e as Error).message)
    }
  }
  async function send(op: string, data: object) {
    if (busy) return
    B(true)
    E('')
    try {
      await request(op, data)
      if (op === 'add_note') D('')
      if (op === 'create_task') N('')
      if (op === 'update_task') setEdit(undefined)
      await sync()
    } catch (e) {
      E((e as Error).message)
      await sync()
    } finally {
      B(false)
    }
  }
  useEffect(() => {
    if (!space) return
    const id = setInterval(() => !document.hidden && void sync(), 10000)
    return () => clearInterval(id)
  }, [space?.project.id, key])
  const task = space?.tasks.find((t) => t.id === taskId),
    editable = space?.member.role === 'editor' && !space.project.locked
  const requests =
    space?.tasks.filter(
      (t) =>
        t.status !== 'done' &&
        !!t.intervention &&
        (!t.interventionMemberId || t.interventionMemberId === space.member.id),
    ) || []
  const visible = mine ? requests : space?.tasks || []
  return (
    <>
      <header>
        <img src="mark.svg" width="32" alt="" />
        Nexo{' '}
        {space && (
          <>
            <span>
              {space.member.name} · {space.member.role === 'editor' ? 'Editor' : 'Leitura'}
            </span>
            <button onClick={() => location.reload()}>Sair</button>
          </>
        )}
      </header>
      {err && <p role="alert">{err}</p>}
      {!space ? (
        <form
          className="login"
          onSubmit={(e) => {
            e.preventDefault()
            void sync(true)
          }}
        >
          <h1>Abrir projeto compartilhado</h1>
          <p>Cole a chave recebida da pessoa que convidou você. Ela vale apenas para o projeto indicado.</p>
          <label>
            Chave de acesso
            <input
              type="password"
              required
              autoComplete="off"
              value={key}
              onChange={(e) => K(e.target.value.trim())}
            />
          </label>
          <button className="primary" disabled={!key}>
            Entrar
          </button>
        </form>
      ) : (
        <>
          <h1>{space.project.name}</h1>
          <p>{space.project.description}</p>
          {editable && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void send('create_task', { title, projectId: space.project.id })
              }}
            >
              <input
                aria-label="Nova tarefa"
                required
                placeholder="Título da tarefa"
                maxLength={512}
                value={title}
                onChange={(e) => N(e.target.value)}
              />
              <button disabled={!title.trim() || busy} className="primary">
                Criar tarefa
              </button>
            </form>
          )}
          <button aria-pressed={mine} className={mine ? 'primary' : ''} onClick={() => filter(!mine)}>
            Minhas pendências · {requests.length}
          </button>
          <div className="board">
            {space.project.columns.map((c) => (
              <section key={c.id} style={{ borderColor: c.color }}>
                <h3>
                  {c.name} <small>{visible.filter((t) => (t.columnId || t.status) === c.id).length}</small>
                </h3>
                {visible
                  .filter((t) => (t.columnId || t.status) === c.id)
                  .map((t) => (
                    <button
                      key={t.id}
                      className="card"
                      onClick={() => {
                        T(t.id)
                        setEdit(undefined)
                        D('')
                      }}
                    >
                      <small>
                        {space.project.key}-{String(t.number).padStart(2, '0')} ·{' '}
                        {t.assignee || 'Sem responsável'}
                      </small>
                      {t.title}
                      {(t.steps.length > 0 || t.intervention) && (
                        <small>
                          {t.steps.length
                            ? t.steps.filter((i) => i.done).length + ' de ' + t.steps.length + ' etapas'
                            : ''}{' '}
                          {t.intervention && (t.steps.length ? ' · ' : '') + 'Precisa de atenção'}
                        </small>
                      )}
                    </button>
                  ))}
              </section>
            ))}
          </div>
          {task && (
            <div
              className="cover"
              onClick={(e) => {
                if (e.target === e.currentTarget) T('')
              }}
            >
              <aside role="dialog" aria-label="Detalhes">
                <button onClick={() => T('')}>Voltar ao quadro</button>
                {edit && editable && !task.locked ? (
                  <form
                    className="rename"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void send('update_task', { taskId, version: edit.version, title: edit.title })
                    }}
                  >
                    <input
                      aria-label="Título da tarefa"
                      required
                      maxLength={512}
                      value={edit.title}
                      onChange={(e) => setEdit({ ...edit, title: e.target.value })}
                    />
                    <button disabled={!edit.title.trim() || busy} className="primary">
                      Salvar
                    </button>
                    <button type="button" onClick={() => setEdit(undefined)}>
                      Cancelar
                    </button>
                  </form>
                ) : (
                  <h2>
                    {task.title}{' '}
                    {editable && !task.locked && (
                      <button
                        className="edit"
                        onClick={() => setEdit({ title: task.title, version: task.version })}
                      >
                        Editar título
                      </button>
                    )}
                  </h2>
                )}
                <p>{task.description}</p>
                {err && <p role="alert">{err}</p>}
                {editable && !task.locked && (
                  <label>
                    Mover para
                    <select
                      disabled={busy || !!edit}
                      value={task.columnId || task.status}
                      onChange={(e) => {
                        const col = space.project.columns.find((c) => c.id === e.target.value)!
                        void send('update_task', {
                          taskId,
                          version: task.version,
                          status: col.status,
                          columnId: col.id,
                        })
                      }}
                    >
                      {space.project.columns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {task.intervention && <p>Solicitação · {task.intervention}</p>}
                {editable &&
                  !task.locked &&
                  task.intervention &&
                  task.interventionMemberId === space.member.id && (
                    <button
                      className="primary"
                      disabled={busy || !!edit}
                      onClick={() => send('resolve_request', { taskId, version: task.version })}
                    >
                      Marcar como resolvida
                    </button>
                  )}
                {task.steps.map((s, i) => (
                  <label key={i} className="step">
                    <input
                      type="checkbox"
                      checked={s.done}
                      disabled={busy || !!edit || !editable || task.locked}
                      onChange={() =>
                        send('update_task', {
                          taskId,
                          version: task.version,
                          steps: task.steps.map((it, j) => (i === j ? { ...it, done: !it.done } : it)),
                        })
                      }
                    />
                    {s.title}
                  </label>
                ))}
                <h3>Próximo passo</h3>
                <p>{task.handoff || 'Nenhuma indicação.'}</p>
                <h3>Comentários</h3>
                {space.notes
                  .filter((n) => n.taskId === task.id)
                  .map((n) => (
                    <p key={n.id}>
                      <strong>{n.author}</strong>
                      <br />
                      {n.body}
                    </p>
                  ))}
                {editable && !task.locked && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void send('add_note', { taskId, body: draft })
                    }}
                  >
                    <input
                      aria-label="Comentário"
                      placeholder="Adicionar comentário"
                      maxLength={5000}
                      value={draft}
                      onChange={(e) => D(e.target.value)}
                    />
                    <button className="primary" disabled={!draft.trim() || busy}>
                      Enviar
                    </button>
                  </form>
                )}
              </aside>
            </div>
          )}
        </>
      )}
      <footer style={{ marginTop: 28, textAlign: 'center' }}>
        <small>
          <a href="licenses.txt" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>
            Licenças do Nexo e de terceiros
          </a>
        </small>
      </footer>
    </>
  )
}
// O portal acompanha o tema do sistema de quem abre o convite.
const scheme = window.matchMedia('(prefers-color-scheme: light)')
const paint = () => (document.body.dataset.theme = scheme.matches ? 'light' : 'dark')
paint()
scheme.addEventListener('change', paint)
createRoot(document.getElementById('root')!).render(<Guest />)
