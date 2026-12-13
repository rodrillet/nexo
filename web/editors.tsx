import { GitLinks } from './github'
import { TaskTools } from './management'
import { TaskForm, StageSelect, Plan, Runs } from './task-flow'
import { Select, Colors, useWorkspace } from './controls'
import { useState, useEffect, type FormEvent } from 'react'
import { ArrowUpRight, MessagesSquare, Pencil, Send, History } from './icons'
import { type Project, type Task, type Note, type Stage, type Activity } from '../server/types'
import {
  Overlay,
  github,
  Logo,
  Status,
  Label,
  PriorityIcon,
  priorities,
  titleKey,
  date,
  time,
  call,
  type Run,
  type GH,
} from './ui'

type FormProps = { close: () => void; run: Run; actor: string }
const read = (form: HTMLFormElement) =>
  Object.fromEntries(new FormData(form).entries()) as Record<string, string>
export function ProjectForm({
  p,
  close,
  run,
  actor,
  select,
  gh,
}: FormProps & { p?: Project; select: (p: Project) => void; gh: GH }) {
  const [color, setColor] = useState(p?.color || '#9582ff'),
    [repos, setRepos] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [loading, load] = useState(false),
    [repo, setRepo] = useState(p?.repo || '')
  const [key, setKey] = useState(p?.key || ''),
    [manual, lock] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true)
    const { name, description } = read(e.currentTarget)
    const data = { name, description, repo: repo.trim() || null, color, actor }
    const result = await run<Project>(
      p ? 'update_project' : 'create_project',
      p ? { ...data, projectId: p.id, version: p.version } : { ...data, key },
      p ? 'Projeto atualizado' : 'Projeto criado',
    )
    setBusy(false)
    if (result) {
      select(result)
      close()
    }
  }
  return (
    <Overlay title={p ? 'Editar projeto' : 'Novo projeto'} close={close}>
      <form onSubmit={submit} className="form">
        <div className="grid project-fields">
          <label>
            Nome do projeto
            <input
              data-focus
              name="name"
              defaultValue={p?.name}
              required
              maxLength={120}
              placeholder="Nome"
              onChange={(e) => {
                if (!manual && !p)
                  setKey(
                    e.target.value
                      .toUpperCase()
                      .normalize('NFD')
                      .replace(/[^A-Z0-9]/g, '')
                      .slice(0, 3),
                  )
              }}
            />
          </label>
          <label>
            Chave
            <input
              required
              value={key}
              onChange={(e) => {
                lock(true)
                setKey(e.target.value.toUpperCase())
              }}
              placeholder="APP"
              pattern="[A-Z0-9]{2,8}"
              title="Use de 2 a 8 letras ou números"
              maxLength={8}
              disabled={!!p}
            />
          </label>
        </div>
        <label>
          Contexto
          <textarea
            name="description"
            rows={3}
            placeholder="Objetivo, decisões e instruções para os agentes"
            defaultValue={p?.description}
          />
        </label>
        <div className="field">
          <span>Cor do projeto</span>
          <Colors value={color} change={setColor} />
        </div>
        <div className="field">
          <label htmlFor="repo">Repositório GitHub · opcional</label>
          <div className="row">
            <input
              id="repo"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="dono/repositório"
            />
            {gh.connected && (
              <button
                type="button"
                className="btn"
                disabled={loading}
                onClick={async () => {
                  load(true)
                  const items = await run<string[]>('github_repos')
                  load(false)
                  setRepos(items || [])
                }}
              >
                {github()}
                {loading ? 'Buscando…' : 'Buscar'}
              </button>
            )}
          </div>
          {!!repos.length && (
            <Select
              label="Repositórios"
              value={repo}
              items={repos.map((r) => ({ label: r, value: r, icon: github(14) }))}
              onChange={setRepo}
              placeholder="Selecione um repositório"
            />
          )}
          <small>Use a aba GitHub para importar issues e comentários.</small>
        </div>
        <footer>
          <button className="btn" type="button" onClick={close}>
            Cancelar
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Salvando…' : p ? 'Salvar alterações' : 'Criar projeto'}
          </button>
        </footer>
      </form>
    </Overlay>
  )
}

export function TaskView({
  p,
  t,
  stage,
  agents,
  notes,
  close,
  run,
  actor,
  history,
  sessionsFirst,
  columnId,
}: {
  sessionsFirst?: boolean
  columnId?: string
  p: Project
  t?: Task
  stage: Stage
  agents: string[]
  notes: Note[]
  history: Activity[]
} & FormProps) {
  const { sessions, git } = useWorkspace()
  const [editing, setEditing] = useState<Task>(),
    [body, setBody] = useState(''),
    [kind, setKind] = useState('comment'),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(''),
    [tab, setTab] = useState(sessionsFirst ? 'sessions' : 'notes')
  useEffect(() => {
    if (tab === 'sessions') document.querySelector('.detail .tabs')?.scrollIntoView({ block: 'start' })
  }, [tab])
  const [events, setEvents] = useState<Activity[]>([])
  useEffect(() => {
    if (tab === 'history' && t)
      void call<{ activity: Activity[] }>('get_task', { taskId: t.id })
        .then((data) => setEvents(data.activity))
        .catch(() => setEvents(history))
  }, [tab, t?.version, history.length])
  if (!t || editing)
    return (
      <Overlay
        kind="wizard"
        title={t ? 'Editar ' + titleKey(p, t) : 'Nova tarefa'}
        close={() => (editing ? setEditing(undefined) : close())}
      >
        <TaskForm
          p={p}
          t={editing}
          stale={!!editing && editing.version !== t?.version}
          status={editing?.status || stage}
          columnId={editing ? undefined : columnId}
          agents={agents}
          close={() => (editing ? setEditing(undefined) : close())}
          run={run}
          actor={actor}
          saved={() => (editing ? setEditing(undefined) : close())}
        />
      </Overlay>
    )
  const update = async (columnId: string) => {
    setBusy(true)
    await run('update_task', {
      taskId: t.id,
      version: t.version,
      columnId,
      status: p.columns.find((c) => c.id === columnId)?.status,
      actor,
    })
    setBusy(false)
  }
  const publish = async (id: string) => {
    setBusy(true)
    await run(
      id === 'issue' ? 'github_publish' : 'github_comment',
      id === 'issue' ? { taskId: t.id } : { noteId: id },
      'Publicado no GitHub',
    )
    setBusy(false)
    setConfirm('')
  }
  return (
    <Overlay kind="drawer" title={titleKey(p, t)} close={close}>
      <div className="detail">
        <div className="row title-row">
          <h1>{t.title}</h1>
          <button className="btn" disabled={t.locked || p.locked} onClick={() => setEditing(t)}>
            <Pencil />
            Editar
          </button>
        </div>
        <TaskTools {...{ p, t, close, run, actor }} />
        <div className="attributes">
          <span>Etapa</span>
          <span className="inline-select">
            <StageSelect
              disabled={busy || t.locked || p.locked}
              value={t.columnId || t.status}
              onChange={update}
            />
          </span>
          <span>Responsável</span>
          <span>
            <Logo name={t.assignee} />
            {t.assignee || 'Sem responsável'}
          </span>
          <span>Prioridade</span>
          <span>
            <PriorityIcon value={t.priority} />
            {priorities[t.priority]}
          </span>
          <span>Prazo</span>
          <span>{t.dueDate ? date(t.dueDate, true) : 'Sem prazo'}</span>
          {!!t.labels.length && (
            <>
              <span>Etiquetas</span>
              <span className="tags">
                {t.labels.map((x) => (
                  <Label text={x} key={x} />
                ))}
              </span>
            </>
          )}
        </div>
        <div className="row task-origin">
          <small>
            Criada em {time(t.createdAt)} · {t.createdBy}
          </small>
          <button onClick={() => setTab('sessions')} className="end">
            {sessions.some((s) => s.taskId === t.id && s.active) ? 'Sessão ativa' : 'Ver sessões'}
          </button>
        </div>
        {history.some((a) => a.sessionId) && (
          <button
            className="agent-history"
            onClick={() => {
              setTab('history')
              document.querySelector('.detail .tabs')?.scrollIntoView({ block: 'start' })
            }}
          >
            <History size={14} /> {history.find((a) => a.sessionId)?.actor} ·{' '}
            {history.find((a) => a.sessionId)?.action}
          </button>
        )}
        <Plan t={t} run={run} actor={actor} />
        <h3>Descrição</h3>
        <p>{t.description || 'Sem descrição.'}</p>
        <h3>Próximo passo</h3>
        <p>{t.handoff || 'Use Editar para registrar o contexto da próxima sessão.'}</p>
        {p.repo && (
          <div className="github-link">
            {t.githubIssue && (
              <a
                target="_blank"
                rel="noreferrer"
                href={'https://github.com/' + p.repo + '/issues/' + t.githubIssue}
              >
                {github()} Issue #{t.githubIssue} <ArrowUpRight size={14} />
              </a>
            )}
            <button disabled={busy} className="btn" onClick={() => setConfirm('issue')}>
              {github()}
              {t.githubIssue ? 'Atualizar issue' : 'Publicar como issue'}
            </button>
          </div>
        )}
        <div className="tabs">
          <button className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>
            <MessagesSquare />
            Discussão ({notes.length})
          </button>
          <button className={tab === 'sessions' ? 'active' : ''} onClick={() => setTab('sessions')}>
            Sessões
          </button>
          <button className={tab === 'github' ? 'active' : ''} onClick={() => setTab('github')}>
            {github(14)} GitHub ({git.filter((e) => e.taskId === t.id).length})
          </button>
          <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
            <History />
            Histórico
          </button>
        </div>
        {tab === 'sessions' ? (
          <Runs t={t} />
        ) : tab === 'github' ? (
          <GitLinks t={t} p={p} run={run} />
        ) : tab === 'notes' ? (
          <>
            <form
              className="comment"
              onSubmit={async (e) => {
                e.preventDefault()
                setBusy(true)
                if (await run('add_note', { author: actor, body, kind, taskId: t.id })) setBody('')
                setBusy(false)
              }}
            >
              <textarea
                rows={2}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={
                  kind === 'analysis' ? 'Registrar uma análise interna…' : 'Escrever um comentário…'
                }
              />
              <div className="row">
                <Select
                  label="Tipo de nota"
                  items={[
                    { value: 'comment', label: 'Comentário' },
                    { value: 'analysis', label: 'Análise' },
                  ]}
                  value={kind}
                  onChange={setKind}
                />
                <div className="spacer" />
                <button className="btn primary" disabled={!body.trim() || busy}>
                  <Send />
                  Adicionar
                </button>
              </div>
            </form>
            {[...notes].reverse().map((n) => (
              <article key={n.id}>
                <div className="row">
                  <Logo name={n.author} />
                  <strong>{n.author}</strong>
                  {n.kind === 'analysis' && <Label text="Análise" />}
                  {n.githubCommentId && github(14)}
                  <small>{time(n.createdAt)}</small>
                  {t.githubIssue && !n.githubCommentId && n.kind === 'comment' && (
                    <button
                      className="icon end"
                      onClick={() => setConfirm(n.id)}
                      title="Enviar comentário ao GitHub"
                    >
                      {github()}
                    </button>
                  )}
                </div>
                <p>{n.body}</p>
              </article>
            ))}
          </>
        ) : (
          events.map((e) => (
            <article key={e.id}>
              <strong>{e.actor}</strong> {e.action} <small>{time(e.createdAt)}</small>
              {e.previousHandoff && <p>Contexto anterior · {e.previousHandoff}</p>}
            </article>
          ))
        )}
        <small>
          Versão {t.version} · Atualizada em {time(t.updatedAt)}
        </small>
      </div>
      {confirm && (
        <Overlay title="Publicar no GitHub" close={() => setConfirm('')}>
          <section className="form">
            <p>
              {confirm === 'issue'
                ? 'O título, a descrição e o estado da tarefa serão enviados para ' + p.repo + '.'
                : 'O comentário será publicado em ' + p.repo + ' #' + t.githubIssue + '.'}
            </p>
            <footer>
              <button className="btn" onClick={() => setConfirm('')}>
                Cancelar
              </button>
              <button className="btn primary" disabled={busy} onClick={() => publish(confirm)}>
                {github()}Publicar
              </button>
            </footer>
          </section>
        </Overlay>
      )}
    </Overlay>
  )
}
export function Find({
  tasks,
  p,
  open,
  close,
}: {
  tasks: Task[]
  p: Project
  open: (t: Task) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const matches = tasks.filter((t) =>
    [t.title, t.description, t.assignee, titleKey(p, t), p.key + '-' + t.number, t.handoff, ...t.labels]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase().trim()),
  )
  return (
    <Overlay title={'Buscar em ' + p.name} close={close}>
      <div className="find">
        <input
          data-focus
          placeholder="Título, chave, responsável ou conteúdo"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && matches.length) open(matches[0])
          }}
        />
        {matches.map((t) => (
          <button key={t.id} onClick={() => open(t)}>
            <Status value={t.status} />
            <code>{titleKey(p, t)}</code>
            <span>{t.title}</span>
          </button>
        ))}
        {!matches.length && <p>Nenhuma tarefa encontrada.</p>}
      </div>
    </Overlay>
  )
}
