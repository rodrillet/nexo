import { useTaskPages } from './task-pages'
import { TaskAudit, Transfers } from './transfers'
import { GitLinks } from './github'
import { TaskTools, TaskMenu } from './management'
import { TaskForm, StageSelect, Plan, Runs } from './task-flow'
import { Select, Colors, Deadline, useWorkspace } from './controls'
import { Trail, trails } from './task-card'
import { LinesSkeleton, useSlow } from './skeleton'
import { Fragment, useState, useEffect, type FormEvent } from 'react'
import { matchCommands, type Command } from './commands'
import {
  AppWindow,
  ArrowUpRight,
  Check,
  Maximize,
  MessagesSquare,
  PanelRight,
  Plus,
  Send,
  History,
  X,
} from './icons'
import {
  type Project,
  type Task,
  type Note,
  type Stage,
  type Session,
  type DetailTab,
  type Activity,
} from '../server/types'
import {
  call,
  fold,
  Overlay,
  Pop,
  Option,
  type DetailMode,
  github,
  Logo,
  Status,
  Label,
  PriorityIcon,
  priorities,
  titleKey,
  time,
  type Run,
  type GH,
  tabKeys,
  ProjectIcon,
  projectIcons,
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
    [icon, setIcon] = useState(p?.icon || ''),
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
    const data = { name, description, repo: repo.trim() || null, color, icon: icon.trim() || null, actor }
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
          <span>Ícone do projeto</span>
          <div className="row icon-picker">
            {Object.keys(projectIcons).map((name) => (
              <button
                type="button"
                key={name}
                className="icon"
                title={name}
                aria-label={'Ícone ' + name}
                aria-pressed={icon === name}
                onClick={() => setIcon(icon === name ? '' : name)}
              >
                <ProjectIcon p={{ icon: name, color, name: '' }} />
              </button>
            ))}
            <input
              aria-label="Emoji do projeto"
              placeholder="ou emoji"
              maxLength={8}
              value={Object.hasOwn(projectIcons, icon) ? '' : icon}
              onChange={(e) => setIcon(e.target.value)}
            />
          </div>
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

const detailModes = {
  drawer: { name: 'Painel lateral', icon: PanelRight },
  dialog: { name: 'Diálogo central', icon: AppWindow },
  page: { name: 'Página inteira', icon: Maximize },
}
/**
 * Texto editado no lugar: clique ou Enter abre o campo, Enter (⌘Enter no texto longo) ou
 * sair do campo grava, Esc desiste. Só grava quando o texto mudou.
 */
function InlineText({
  label,
  value,
  save,
  render,
  disabled,
  multiline,
}: {
  label: string
  value: string
  save: (v: string) => void
  render: (v: string) => React.ReactNode
  disabled?: boolean
  multiline?: boolean
}) {
  const [draft, setDraft] = useState<string>()
  const commit = () => {
    const next = multiline ? draft : draft?.trim()
    setDraft(undefined)
    if (next !== undefined && next !== value && (multiline || next)) save(next)
  }
  if (draft === undefined)
    return (
      <div
        className="inline-text"
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label={'Editar ' + label.toLowerCase()}
        aria-disabled={disabled}
        onClick={() => !disabled && setDraft(value)}
        onKeyDown={(e) => {
          if (!disabled && e.key === 'Enter') {
            e.preventDefault()
            setDraft(value)
          }
        }}
      >
        {render(value)}
      </div>
    )
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDraft(undefined)
    }
    if (e.key === 'Enter' && (!multiline || e.metaKey)) {
      e.preventDefault()
      commit()
    }
  }
  return multiline ? (
    <textarea
      className="inline-edit"
      aria-label={label}
      autoFocus
      rows={Math.min(14, Math.max(4, draft.split('\n').length + 1))}
      maxLength={131072}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={keys}
    />
  ) : (
    <input
      className="inline-edit title-edit"
      aria-label={label}
      autoFocus
      maxLength={512}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={keys}
    />
  )
}
/** Campo curto para pôr uma etiqueta, com as já usadas no projeto como sugestão. */
function AddLabel({ known, add }: { known: string[]; add: (label: string) => void }) {
  const [text, setText] = useState('')
  const id = 'labels-' + known.length
  return (
    <form
      className="add-label"
      onSubmit={(e) => {
        e.preventDefault()
        const l = text.trim().slice(0, 64)
        if (l) add(l)
        setText('')
      }}
    >
      <input
        aria-label="Adicionar etiqueta"
        placeholder="Adicionar"
        list={id}
        maxLength={64}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) =>
          e.key === 'Escape' && text && (e.preventDefault(), e.stopPropagation(), setText(''))
        }
      />
      <datalist id={id}>
        {known.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
    </form>
  )
}
/** Confirmação discreta de que a edição no lugar foi gravada; some sozinha. */
function Saved() {
  const [on, set] = useState(true)
  useEffect(() => {
    const id = setTimeout(() => set(false), 2000)
    return () => clearTimeout(id)
  }, [])
  return (
    <span className="row saved" role="status">
      {on && (
        <>
          <Check size={14} />
          Salvo
        </>
      )}
    </span>
  )
}
export function TaskView({
  p,
  t,
  stage,
  agents,
  noteCount,
  close,
  run,
  actor,
  eventId,
  sessionsFirst,
  columnId,
  mode = 'drawer',
  setMode,
}: {
  sessionsFirst?: boolean
  columnId?: string
  mode?: DetailMode
  setMode?: (m: DetailMode) => void
  p: Project
  t?: Task
  stage: Stage
  agents: string[]
  noteCount: number
  eventId?: string
} & FormProps) {
  const { sessions, git, tasks } = useWorkspace()
  const [editing, setEditing] = useState<Task>(),
    [body, setBody] = useState(''),
    [kind, setKind] = useState('comment'),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(''),
    [saved, setSaved] = useState(0),
    [tab, setTab] = useState<DetailTab | 'github'>(sessionsFirst ? 'sessions' : 'notes')
  useEffect(() => {
    if (tab === 'sessions' || tab === 'history')
      document.querySelector('.detail .tabs')?.scrollIntoView({ block: 'start' })
  }, [tab])
  const signal = [t?.version, eventId, noteCount, sessions.find((s) => s.taskId === t?.id)?.lastSeenAt].join(
    ':',
  )
  const { page, more, error: pageError, loading } = useTaskPages(editing ? undefined : t?.id, tab, signal)
  const waiting = useSlow(loading && !page.items.length && tab !== 'github')
  if (!t || editing)
    return (
      <TaskForm
        key={p.id + ':' + (editing?.id ?? 'new')}
        p={p}
        t={editing}
        stale={!!editing && editing.version !== t?.version}
        status={editing?.status || stage}
        columnId={editing ? undefined : columnId}
        agents={agents}
        close={() => (editing ? setEditing(undefined) : close())}
        run={run}
        actor={actor}
      />
    )
  const locked = t.locked || p.locked
  /** Grava um fato editado no lugar e confirma com "Salvo" no cabeçalho. */
  const change = async (fields: object) => {
    setBusy(true)
    if (await run('update_task', { taskId: t.id, version: t.version, actor, ...fields }))
      setSaved((n) => n + 1)
    setBusy(false)
  }
  const update = (columnId: string) =>
    change({
      columnId,
      status: p.columns.find((c) => c.id === columnId)?.status,
      completeSteps: p.columns.find((c) => c.id === columnId)?.status === 'done' || undefined,
    })
  const people = [...new Set([...agents, actor, ...(t.assignee ? [t.assignee] : [])])]
  const ModeIcon = detailModes[mode].icon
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
    <Overlay
      kind={'task-detail ' + mode}
      title={titleKey(p, t)}
      close={close}
      tools={
        <>
          {saved > 0 && <Saved key={saved} />}
          {setMode && (
            <Pop button={<ModeIcon />} title="Modo de abertura" className="icon">
              <b>Abrir tarefas em</b>
              {(Object.keys(detailModes) as DetailMode[]).map((m) => {
                const Icon = detailModes[m].icon
                return (
                  <Option key={m} active={m === mode} action={() => setMode(m)}>
                    <Icon />
                    {detailModes[m].name}
                  </Option>
                )
              })}
            </Pop>
          )}
          <TaskMenu {...{ p, t, close, run, actor }} edit={() => setEditing(t)} />
        </>
      }
    >
      <div className="detail">
        <InlineText
          label="Título"
          value={t.title}
          disabled={busy || locked}
          save={(title) => change({ title })}
          render={(v) => <h1>{v}</h1>}
        />
        <div className="facts" inert={busy || locked}>
          <span className="fact">
            <small>Etapa</small>
            <StageSelect value={t.columnId || t.status} onChange={update} />
          </span>
          <span className="fact">
            <small>Responsável</small>
            <Select
              label="Responsável"
              value={t.assignee || ''}
              items={[
                { value: '', label: 'Sem responsável' },
                ...people.map((a) => ({ value: a, label: a, icon: <Logo name={a} size={16} /> })),
              ]}
              onChange={(v) => change({ assignee: v || null })}
            />
          </span>
          <span className="fact">
            <small>Prioridade</small>
            <Select
              label="Prioridade"
              value={t.priority}
              items={(Object.keys(priorities) as Task['priority'][]).map((v) => ({
                value: v,
                label: priorities[v],
                icon: <PriorityIcon value={v} />,
              }))}
              onChange={(v) => change({ priority: v })}
            />
          </span>
          <span className="fact">
            <small>Prazo</small>
            <Deadline value={t.dueDate || ''} change={(v) => change({ dueDate: v || null })} />
          </span>
          {!!t.labels.length && (
            <span className="fact tags">
              <small>Etiquetas</small>
              <span className="row">
                {t.labels.map((x) => (
                  <span className="label-edit" key={x}>
                    <Label text={x} />
                    <button
                      className="icon tiny"
                      aria-label={'Remover etiqueta ' + x}
                      onClick={() => change({ labels: t.labels.filter((l) => l !== x) })}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </span>
            </span>
          )}
          <span className="fact">
            <small>{t.labels.length ? 'Nova etiqueta' : 'Etiquetas'}</small>
            <AddLabel
              known={[...new Set([...Object.keys(p.labelColors), ...tasks.flatMap((x) => x.labels)])].filter(
                (l) => !t.labels.includes(l),
              )}
              add={(l) => change({ labels: [...t.labels, l] })}
            />
          </span>
        </div>
        <TaskTools {...{ p, t, close, run, actor }} />
        <div className="row task-origin">
          <small>
            Criada em {time(t.createdAt)} · {t.createdBy}
          </small>
          <button onClick={() => setTab('sessions')} className="end">
            {sessions.some((s) => s.taskId === t.id && s.active) ? 'Sessão ativa' : 'Ver sessões'}
          </button>
        </div>
        <Trail hops={trails(sessions).get(t.id) || []} />
        <Transfers
          {...{ p, t, actor, run }}
          audit={() => {
            setTab('history')
            document.querySelector('.detail .tabs')?.scrollIntoView({ block: 'start' })
          }}
        />
        <Plan t={t} run={run} actor={actor} />
        <h3>Descrição</h3>
        <InlineText
          label="Descrição"
          multiline
          value={t.description}
          disabled={busy || locked}
          save={(description) => change({ description })}
          render={(v) => <p>{v || 'Sem descrição. Clique para escrever.'}</p>}
        />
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
        <div role="tablist" onKeyDown={tabKeys} className="tabs">
          <button
            role="tab"
            aria-selected={tab === 'notes'}
            tabIndex={tab === 'notes' ? 0 : -1}
            className={tab === 'notes' ? 'active' : ''}
            onClick={() => setTab('notes')}
          >
            <MessagesSquare />
            Discussão ({noteCount})
          </button>
          <button
            role="tab"
            aria-selected={tab === 'sessions'}
            tabIndex={tab === 'sessions' ? 0 : -1}
            className={tab === 'sessions' ? 'active' : ''}
            onClick={() => setTab('sessions')}
          >
            Sessões
          </button>
          <button
            role="tab"
            aria-selected={tab === 'github'}
            tabIndex={tab === 'github' ? 0 : -1}
            className={tab === 'github' ? 'active' : ''}
            onClick={() => setTab('github')}
          >
            {github(14)} GitHub ({git.filter((e) => e.taskId === t.id).length})
          </button>
          <button
            role="tab"
            aria-selected={tab === 'history'}
            tabIndex={tab === 'history' ? 0 : -1}
            className={tab === 'history' ? 'active' : ''}
            onClick={() => setTab('history')}
          >
            <History />
            Histórico
          </button>
        </div>
        {waiting && <LinesSkeleton />}
        {tab === 'sessions' ? (
          <Runs t={t} rows={page.items as Session[]} />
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
            {(page.items as Note[]).map((n) => (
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
          <TaskAudit events={page.items as Activity[]} sessions={page.sessions} />
        )}
        {tab !== 'github' && (
          <>
            {pageError && (
              <p className="warning" role="alert">
                {pageError}
              </p>
            )}
            {(page.next || loading || pageError) && (
              <button className="btn" disabled={loading} onClick={more}>
                {loading ? 'Carregando…' : pageError ? 'Tentar de novo' : 'Carregar mais'}
              </button>
            )}
          </>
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
type Found = {
  id: string
  projectId: string
  key: string
  number: number
  title: string
  status: Stage
  match: string
}
const matchNames: Record<string, string> = { description: 'descrição', handoff: 'handoff', note: 'nota' }

/** Realça o trecho buscado ignorando acentos e caixa. */
function Highlight({ text, query }: { text: string; query: string }) {
  const needle = fold(query.trim())
  const at = needle ? fold(text).indexOf(needle) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  )
}

/** Paleta ⌘K: comandos do app e da tarefa aberta, seguidos da busca de tarefas. */
export function Find({
  tasks,
  p,
  open,
  jump,
  close,
  commands = [],
  quickCreate,
}: {
  /** Cria uma tarefa com o texto buscado quando nada foi encontrado. */
  quickCreate?: (title: string) => void
  tasks: Task[]
  p: Project
  open: (t: Task) => void
  jump: (projectId: string, taskId: string) => void
  close: () => void
  commands?: Command[]
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [remote, setRemote] = useState<Found[]>([])
  const needle = fold(query.trim())
  // Sem texto, só os grupos de uso frequente; com texto, tudo o que casar.
  const actions = needle
    ? matchCommands(commands, query).slice(0, 8)
    : commands.filter((c) => c.group !== 'Exibição' && c.group !== 'Projetos')
  const local = needle
    ? tasks
        .filter((t) =>
          fold(
            [
              t.title,
              t.description,
              t.assignee,
              titleKey(p, t),
              p.key + '-' + t.number,
              t.handoff,
              ...t.labels,
            ].join(' '),
          ).includes(needle),
        )
        .slice(0, 50)
    : tasks.filter((t) => t.status !== 'done').slice(0, 8)
  // Notas e outros projetos vêm do servidor (search_tasks), sem repetir o que já está acima.
  useEffect(() => {
    if (needle.length < 2) {
      setRemote([])
      return
    }
    const timer = window.setTimeout(() => {
      call<Found[]>('search_tasks', { query: query.trim(), limit: 20 })
        .then(setRemote)
        .catch(() => setRemote([]))
    }, 200)
    return () => clearTimeout(timer)
  }, [needle])
  const shown = new Set(local.map((t) => t.id))
  const extra = remote.filter((r) => !shown.has(r.id))
  const first = actions.length
  const total = first + local.length + extra.length
  // A paleta fecha antes de agir: o comando pode abrir outro painel.
  const pick = (i: number) => {
    close()
    if (i < first) actions[i].run()
    else if (i < first + local.length) open(local[i - first])
    else {
      const found = extra[i - first - local.length]
      if (found) jump(found.projectId, found.id)
    }
  }
  useEffect(() => setActive(0), [needle])
  useEffect(() => {
    document.getElementById('find-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <Overlay title="Paleta de comandos" kind="palette" close={close}>
      <div className="find">
        <input
          data-focus
          placeholder="Comando, título, chave, responsável ou nota"
          type="search"
          role="combobox"
          aria-expanded={total > 0}
          aria-controls="find-results"
          aria-activedescendant={total ? 'find-' + active : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && total) {
              e.preventDefault()
              setActive((active + 1) % total)
            } else if (e.key === 'ArrowUp' && total) {
              e.preventDefault()
              setActive((active - 1 + total) % total)
            } else if (e.key === 'Enter' && total) pick(active)
          }}
        />
        <div id="find-results" role="listbox" aria-label="Resultados">
          {actions.map((c, i) => (
            <Fragment key={c.id}>
              {c.group !== actions[i - 1]?.group && <small className="find-group">{c.group}</small>}
              <button
                id={'find-' + i}
                role="option"
                aria-selected={i === active}
                className={'find-command' + (i === active ? ' active' : '')}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span>
                  <Highlight text={c.name} query={query} />
                </span>
                {c.keys && <kbd>{c.keys}</kbd>}
              </button>
            </Fragment>
          ))}
          {local.length > 0 && <small className="find-group">{needle ? 'Tarefas' : 'Em aberto'}</small>}
          {local.map((t, j) => {
            const i = first + j
            return (
              <button
                key={t.id}
                id={'find-' + i}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <Status value={t.status} />
                <code>{titleKey(p, t)}</code>
                <span>
                  <Highlight text={t.title} query={query} />
                </span>
              </button>
            )
          })}
          {extra.length > 0 && <small className="find-group">Notas e outros projetos</small>}
          {extra.map((r, j) => {
            const i = first + local.length + j
            return (
              <button
                key={r.id}
                id={'find-' + i}
                role="option"
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <Status value={r.status} />
                <code>{r.key + '-' + String(r.number).padStart(2, '0')}</code>
                <span>
                  <Highlight text={r.title} query={query} />
                </span>
                {matchNames[r.match] && <em>em {matchNames[r.match]}</em>}
              </button>
            )
          })}
        </div>
        {needle && !total && (
          <div className="find-empty">
            <p>Nada com “{query.trim()}” em comandos ou tarefas.</p>
            {quickCreate && !p.locked && (
              <button
                className="btn"
                onClick={() => {
                  close()
                  quickCreate(query.trim())
                }}
              >
                <Plus />
                Criar tarefa com este título
              </button>
            )}
          </div>
        )}
        <small className="find-hint">↑ ↓ para navegar · Enter para executar · Esc para fechar</small>
      </div>
    </Overlay>
  )
}
