import { useInbox, RequestMenu } from './inbox'
import type { PendingRequest } from '../server/attention'
import { ContextMenu, type Anchor } from './context-menu'
import { Library, Confirm } from './management'
import { Admin, type ProjectTab } from './admin'
import { MonitorPanel } from './monitor'
import { Archive, Copy, LockKeyhole, Trash2, Inbox, UsersRound, Columns3, Radio, Tag } from './icons'
import { StoragePanel } from './storage'
import { Hints } from './hints'
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import {
  HardDrive,
  Search,
  PanelLeft,
  SquareKanban,
  ChartNoAxesColumn,
  Activity,
  Plus,
  Settings,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Pencil,
  EyeOff,
  X,
  Check,
  FolderKanban,
  Cable,
  Command,
  CircleAlert,
  RefreshCw,
  Folder,
  WifiOff,
  Keyboard,
} from './icons'
import type { Task, Project, Stage, Snapshot } from '../server/types'
import {
  Logo,
  ProjectIcon,
  Pop,
  Option,
  Empty,
  Overlay,
  call,
  github,
  sample,
  type Prefs,
  type Init,
  type Run,
  type GH,
  titleKey,
  useTheme,
  systemTheme,
} from './ui'
import { ProjectForm, TaskView, Find } from './editors'
import { MCP, GitHubPanel } from './panels'
import { Settings as Preferences, Setup } from './setup'
import { Workspace, native, copy } from './controls'
import { AgentForm } from './task-flow'
import { Stats, Timeline } from './insights'
import type { GitEvent } from '../server/github-events'
import { Board, needs } from './board'
import './style.css'
import './workspace.css'

type Dialog =
  | 'admin'
  | 'trash'
  | 'library'
  | 'archive'
  | 'storage'
  | 'health'
  | 'project'
  | 'edit'
  | 'mcp'
  | 'github'
  | 'settings'
  | 'task'
  | 'search'
  | 'agent'
  | 'keys'
  | 'connection'
  | ''
type Page = 'Tarefas' | 'Atividade' | 'Métricas'
function App() {
  const [init, setInit] = useState<Init>(),
    [prefs, setPrefs] = useState<Prefs>({}),
    [data, setData] = useState<Snapshot & { git?: GitEvent[]; syncError?: boolean }>(),
    [current, setCurrent] = useState(''),
    [online, setOnline] = useState(false),
    [gh, setGh] = useState<GH>({ connected: false })
  const [narrow, setNarrow] = useState(window.innerWidth < 980),
    [drawer, setDrawer] = useState(false)
  useEffect(() => {
    const resize = () => {
      setNarrow(window.innerWidth < 980)
      setDrawer(false)
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  function toggleSidebar() {
    if (narrow) setDrawer(!drawer)
    else void save({ collapsed: !prefs.collapsed })
  }
  const box = useInbox(prefs.sound !== false)
  const jump = useRef<PendingRequest | undefined>(undefined)
  const [sessionsFirst, focusSessions] = useState(false)
  const [initial, I] = useState<ProjectTab>('columns'),
    [mine, mineOnly] = useState(false),
    [columnId, col] = useState<string>()
  function manage(tab: ProjectTab) {
    I(tab)
    show('admin')
  }
  const [page, go] = useState<Page>('Tarefas'),
    [dialog, show] = useState<Dialog>(''),
    [stage, setStage] = useState<Stage>('todo'),
    [id, setId] = useState(''),
    [agent, setAgent] = useState('')
  const [toast, setToast] = useState({ text: '', error: false }),
    [error, fail] = useState('')
  const timer = useRef(0),
    revision = useRef(0),
    chosen = useRef(''),
    ready = useRef(false),
    live = useRef(false)
  const [menu, setMenu] = useState<
    Anchor & { project?: Project; lane?: string; person?: string; aside: boolean }
  >()
  const [target, setTarget] = useState<Project>()
  const [archiving, setArchiving] = useState(false)
  const projects = data?.projects.filter((p) => !p.archived && !prefs.hidden?.includes(p.id)) || []
  const p = projects.find((p) => p.id === current),
    tasks = data?.tasks || [],
    done = tasks.filter((t) => t.status === 'done').length
  const agents = [
    ...new Set([
      ...(data?.agents || []).map((a) => a.name),
      ...tasks.map((t) => t.assignee).filter((x): x is string => !!x),
    ]),
  ].sort((a, b) => (a === 'Codex' ? -1 : b === 'Codex' ? 1 : a.localeCompare(b)))
  useEffect(() => {
    if (data && !p && projects.length && current === chosen.current) switchTo(projects[0])
  }, [data, p, prefs.hidden])
  const actor = prefs.name || 'Você'
  const theme = useTheme(prefs.theme)
  // Valor estável: toasts e menus do App não re-renderizam todos os consumidores do quadro.
  const workspace = useMemo(
    () => ({
      recipients: data?.recipients || [],
      desktopId: data?.desktopId,
      project: p!,
      tasks,
      agents: data?.agents || [],
      sessions: data?.sessions || [],
      git: data?.git || [],
      actor,
      photo: prefs.photo,
    }),
    [data, p, actor, prefs.photo],
  )
  const previous = useRef<{ id: string; tasks: Task[] } | null>(null)
  // Tarefas alteradas por esta janela nos últimos segundos: não viram aviso nem som.
  const ownEdits = useRef(new Map<string, number>())
  useEffect(() => {
    if (!data || !p) return
    const last = previous.current
    previous.current = { id: p.id, tasks }
    if (!last || last.id !== p.id || last.tasks === tasks) return
    const old = new Map(last.tasks.map((t) => [t.id, t]))
    const recent = Date.now() - 15000
    for (const [id, at] of ownEdits.current) if (at < recent) ownEdits.current.delete(id)
    const changes = tasks.flatMap((t) => {
      if (ownEdits.current.has(t.id)) return []
      const prior = old.get(t.id)
      if (
        t.requestId &&
        prior?.requestId !== t.requestId &&
        (!t.interventionMemberId || t.interventionMemberId === data.desktopId)
      )
        return []
      const action = !prior
        ? 'Nova tarefa'
        : t.assignee === actor && prior.assignee !== actor && t.status !== 'done'
          ? 'Atribuída a você'
          : t.status !== prior.status || t.columnId !== prior.columnId
            ? 'Mudou de etapa'
            : ''
      return action ? [action + ' · ' + titleKey(p, t) + ' · ' + t.title] : []
    })
    if (changes.length) {
      const text = changes.length === 1 ? changes[0] : changes.length + ' atualizações no quadro'
      if (prefs.sound !== false) native('nexoNotify', text.slice(0, 160))
      if (!document.querySelector('dialog[open]')) message(text)
    }
  }, [data, p, prefs.sound])
  function message(text: string, error = false) {
    clearTimeout(timer.current)
    setToast({ text, error })
    timer.current = window.setTimeout(() => setToast({ text: '', error: false }), error ? 7500 : 2800)
  }
  const etagFor = useRef<{ project?: string; etag?: string }>({})
  async function refresh() {
    const token = ++revision.current
    try {
      const projectId = chosen.current || undefined
      // Sem pedido pendente, o servidor pode responder só que nada mudou.
      const etag = !jump.current && etagFor.current.project === projectId ? etagFor.current.etag : undefined
      const reply = await call<Snapshot & { etag?: string; unchanged?: boolean }>('board', {
        projectId,
        etag,
      })
      if (token !== revision.current) return
      if (reply.unchanged) {
        fail('')
        setOnline(live.current)
        return
      }
      const { etag: next, ...info } = reply
      etagFor.current = { project: projectId, etag: next }
      const project = chosen.current || info.projects[0]?.id || ''
      chosen.current = project
      setCurrent(project)
      setData(info)
      if (openAfter.current) {
        const target = info.tasks.find((t) => t.id === openAfter.current)
        openAfter.current = undefined
        if (target) open(target)
      }
      if (jump.current?.projectId === project) {
        const pending = jump.current
        jump.current = undefined
        const target = info.tasks.find((t) => t.id === pending.taskId && t.requestId === pending.id)
        if (target && !document.querySelector('dialog[open]')) open(target)
        else message('O pedido mudou ou foi resolvido. Confira as pendências.')
      }
      fail('')
      setOnline(live.current)
    } catch (e) {
      if (token !== revision.current) return
      jump.current = undefined
      setOnline(false)
      fail((e as Error).message)
      if (chosen.current && /encontrado|lixeira/.test((e as Error).message)) {
        chosen.current = ''
        void refresh()
      }
    }
  }
  const githubCheck = async () => {
    setGh(await call<GH>('github_status').catch(() => ({ connected: false })))
  }
  useEffect(() => {
    let debounce = 0,
      background = 0,
      changes = 0
    // Falhas em segundo plano aparecem uma vez por minuto, sem inundar a tela.
    let warned = 0
    const stale = (what: string) => {
      if (Date.now() - warned < 60000) return
      warned = Date.now()
      message(what + ' desatualizadas. O Nexo tenta de novo sozinho.', true)
    }
    const updateInbox = () => void box.check().catch(() => stale('Pendências'))
    const backgroundChange = () => {
      clearTimeout(background)
      const version = ++changes
      background = window.setTimeout(() => {
        updateInbox()
        void call<Project[]>('list_projects', { full: true })
          .then((projects) => {
            if (changes === version) setData((prev) => (prev ? { ...prev, projects } : prev))
          })
          .catch(() => stale('Listas de projetos'))
      }, 80)
    }
    const schedule = () => {
      if (!ready.current) return
      clearTimeout(debounce)
      debounce = window.setTimeout(() => {
        updateInbox()
        void refresh()
      }, 100)
    }
    const stream = new EventSource('events')
    stream.onmessage = (e) => {
      if (e.data === 'reload' && ready.current) {
        location.reload()
        return
      }
      if (
        ready.current &&
        e.data.startsWith('change:') &&
        chosen.current &&
        e.data.slice(7) !== chosen.current
      ) {
        backgroundChange()
        return
      }
      if (e.data === 'offline') {
        live.current = false
        setOnline(false)
        return
      }
      if (e.data === 'online') {
        live.current = true
        setOnline(true)
      }
      schedule()
    }
    stream.onerror = () => {
      live.current = false
      setOnline(false)
    }
    call<Init>('init')
      .then(async (x) => {
        setInit(x)
        setPrefs(x.preferences)
        if (!x.configured) return
        chosen.current = x.preferences.last || ''
        ready.current = true
        updateInbox()
        await refresh()
      })
      .catch((e) => fail(e.message))
    void githubCheck()
    const sessionsCheck = setInterval(() => {
      if (live.current && ready.current && document.visibilityState === 'visible') schedule()
    }, 45000)
    const polling = setInterval(() => {
      if (!live.current) schedule()
    }, 7500)
    window.addEventListener('focus', schedule)
    return () => {
      stream.close()
      clearTimeout(background)
      clearTimeout(debounce)
      clearInterval(polling)
      clearInterval(sessionsCheck)
      window.removeEventListener('focus', schedule)
    }
  }, [])
  useEffect(() => {
    if (init)
      native(
        'nexoStatus',
        !init.configured ? (init.startupError ? 'unavailable' : 'setup') : online ? 'online' : 'offline',
      )
  }, [init, online])
  const run: Run = async <T,>(op: Parameters<Run>[0], input: object = {}, text?: string, reload = true) => {
    try {
      const own = (input as { taskId?: unknown }).taskId
      if (typeof own === 'string') ownEdits.current.set(own, Date.now())
      const value = await call<T>(op, input)
      const made = op === 'create_task' && (value as { id?: unknown } | undefined)?.id
      if (typeof made === 'string') ownEdits.current.set(made, Date.now())
      if (op === 'trash_project' && (input as { projectId: string }).projectId === current) {
        chosen.current = projects.find((x) => x.id !== current)?.id || ''
        void save({ last: chosen.current || undefined })
      }
      if (reload && !['github_repos', 'github_status'].includes(op)) await refresh()
      if (text) message(text)
      return value
    } catch (e) {
      message((e as Error).message, true)
      void refresh()
    }
  }
  async function save(changes: Prefs) {
    try {
      await call('settings', changes)
      setPrefs((old) => ({ ...old, ...changes }))
      return true
    } catch {
      message('Falha ao salvar as preferências.', true)
      return false
    }
  }
  async function openRequest(r: PendingRequest) {
    if (document.querySelector('dialog[open]'))
      return message('Feche o painel atual para abrir a pendência.', true)
    const project = data?.projects.find((p) => p.id === r.projectId && !p.archived)
    if (!project) return message('Projeto indisponível. Atualize as pendências.', true)
    if (
      prefs.hidden?.includes(project.id) &&
      !(await save({ hidden: prefs.hidden.filter((id) => id !== project.id) }))
    )
      return
    setDrawer(false)
    switchTo(project, r)
  }
  function switchTo(next: Project, request?: PendingRequest) {
    jump.current = request
    setMenu(undefined)
    setTarget(undefined)
    chosen.current = next.id
    void save({ last: next.id })
    setAgent('')
    mineOnly(false)
    go('Tarefas')
    show('')
    void refresh()
  }
  function close() {
    setTarget(undefined)
    setMenu(undefined)
    focusSessions(false)
    show('')
  }
  async function hideProject(project: Project) {
    if (!(await save({ hidden: [...new Set([...(prefs.hidden || []), project.id])] }))) return
    if (project.id === current) {
      const next = projects.find((x) => x.id !== project.id)
      if (next) switchTo(next)
    }
    message('Projeto oculto neste Mac. Restaure em Ocultos e lixeira.')
  }
  function projectAction(project: Project, action: 'archive' | 'trash' | 'edit') {
    setDrawer(false)
    setTarget(project)
    show(action)
  }
  function projectOptions(project: Project) {
    return (
      <>
        <button
          className="option"
          onClick={() =>
            void run('update_project', {
              projectId: project.id,
              version: project.version,
              actor,
              locked: !project.locked,
            })
          }
        >
          <LockKeyhole />
          {project.locked ? 'Desbloquear' : 'Bloquear'} projeto
        </button>
        <button
          className="option"
          onClick={() => void hideProject(project)}
          title="Remover só desta barra lateral. O projeto continua ativo para a equipe."
        >
          <EyeOff />
          Ocultar projeto
        </button>
        <button
          className="option"
          disabled={project.locked}
          onClick={() => projectAction(project, 'archive')}
          title="Pausar o trabalho de todos e guardar o projeto com o histórico"
        >
          <Archive />
          Arquivar projeto
        </button>
        <hr />
        <button
          className="option danger"
          disabled={project.locked}
          onClick={() => projectAction(project, 'trash')}
        >
          <Trash2 />
          Excluir projeto
        </button>
      </>
    )
  }
  const lane = p?.columns.find((c) => c.id === menu?.lane)
  async function copyText(value: string) {
    if (await copy(value)) message('Copiado')
    else message('Não foi possível copiar.', true)
  }
  function create(s: Stage = 'todo', lane?: string) {
    if (p?.locked) {
      message('Desbloqueie o projeto para criar tarefas.', true)
      return
    }
    col(lane)
    focusSessions(false)
    setId('')
    setStage(s)
    show('task')
  }
  function open(t: Task) {
    focusSessions(false)
    setId(t.id)
    show('task')
  }
  // Abre uma tarefa de outro projeto: troca o quadro e abre quando o snapshot chegar.
  const openAfter = useRef<string | undefined>(undefined)
  function jumpTo(projectId: string, taskId: string) {
    const task = projectId === current ? tasks.find((t) => t.id === taskId) : undefined
    if (task) return open(task)
    const target = data?.projects.find((x) => x.id === projectId)
    if (!target) return message('Projeto não encontrado ou oculto.', true)
    openAfter.current = taskId
    show('')
    switchTo(target)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!ready.current || document.querySelector('dialog[open]')) return
      if (
        !e.metaKey &&
        !e.ctrlKey &&
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,[contenteditable=true]')
      )
        return
      if (e.key === 'Escape') setDrawer(false)
      if (e.metaKey || e.ctrlKey) {
        if (e.shiftKey && e.key.toLowerCase() === 'l') {
          e.preventDefault()
          show('library')
        }
        if (e.shiftKey && e.key.toLowerCase() === 'f' && p) {
          e.preventDefault()
          go('Tarefas')
          setAgent('')
          mineOnly(true)
        }
        if (e.key.toLowerCase() === 'k' && p) {
          e.preventDefault()
          show('search')
        }
        if (e.key === 'b') {
          e.preventDefault()
          toggleSidebar()
        }
        if (e.shiftKey && e.key.toLowerCase() === 'm') {
          e.preventDefault()
          show('mcp')
        }
        if (['1', '2', '3'].includes(e.key) && p) {
          e.preventDefault()
          mineOnly(false)
          go((['Tarefas', 'Atividade', 'Métricas'] as const)[Number(e.key) - 1])
        }
        if (e.key.toLowerCase() === 'n') {
          e.preventDefault()
          if (p && !e.shiftKey) create()
          else show('project')
        }
        if (e.key === ',') {
          e.preventDefault()
          show('settings')
        }
      } else if (e.key === 'c' && !e.altKey && p) create()
    }
    function command(e: Event) {
      if (!ready.current) return
      if (document.querySelector('dialog[open]')) {
        message('Conclua ou feche o painel aberto antes de usar o menu.', true)
        return
      }
      const action = (e as CustomEvent<string>).detail
      if (action === 'task') {
        if (p) create()
        else show('project')
      }
      if (action === 'settings' || action === 'mcp') show(action)
      if (action === 'search' && p) show('search')
    }
    window.addEventListener('nexo-command', command)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('nexo-command', command)
    }
  }, [p, prefs.collapsed, narrow, drawer])
  const active = tasks.find((t) => t.id === id)
  const progress = tasks.length ? Math.round((done / tasks.length) * 100) : 0
  const alert = toast.text ? (
    <div role={toast.error ? 'alert' : undefined} className={'toast ' + (toast.error ? 'error' : '')}>
      {toast.error ? <CircleAlert aria-hidden /> : <Check aria-hidden />}
      {toast.text}
      <button className="icon" aria-label="Fechar aviso" onClick={() => setToast({ text: '', error: false })}>
        <X />
      </button>
    </div>
  ) : null
  // O aviso de erro precisa ficar dentro do diálogo aberto. Lê o DOM depois do commit,
  // quando o diálogo desta renderização já existe.
  const [modal, setModal] = useState<Element | null>(null)
  useLayoutEffect(() => {
    setModal(toast.error ? (Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? null) : null)
  }, [toast, dialog])
  if (init && !init.configured)
    return (
      <div className="app onboarding" data-theme={theme}>
        <Setup init={init} first />
      </div>
    )
  if (!data || !init)
    return (
      <div className="startup" data-theme={init ? theme : systemTheme()}>
        <img src="mark.svg" width="40" alt="Nexo" />
        {error ? (
          <>
            <p>{error}</p>
            <button className="btn" onClick={() => location.reload()}>
              <RefreshCw />
              Tentar novamente
            </button>
          </>
        ) : (
          <div className="loadbar" />
        )}
      </div>
    )
  const sidebar = narrow ? drawer : !prefs.collapsed
  const activeSessions = data.sessions?.filter((s) => s.active) || []
  return (
    <Workspace.Provider value={workspace}>
      <div
        onContextMenu={(event) => {
          const el = event.target as Element
          if (
            el.closest('input,textarea,[contenteditable=true],a[href]') ||
            window.getSelection()?.toString()
          )
            return
          event.preventDefault()
          const projectId = el.closest<HTMLElement>('[data-project]')?.dataset.project
          setMenu({
            x: event.clientX,
            y: event.clientY,
            dialog: el.closest('dialog'),
            aside: !!el.closest('aside'),
            project: projects.find((x) => x.id === projectId),
            lane: el.closest<HTMLElement>('[data-lane]')?.dataset.lane,
            person: el.closest<HTMLElement>('[data-agent]')?.dataset.agent,
          })
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
          const el = e.target as HTMLElement
          if (el.closest('input,textarea,[contenteditable=true]')) return
          e.preventDefault()
          const r = el.getBoundingClientRect()
          el.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: r.left + 16,
              clientY: r.bottom + 3,
            }),
          )
        }}
        data-density={prefs.density || 'normal'}
        className={'app ' + (init.desktop ? 'desktop ' : '') + (sidebar ? '' : 'collapsed')}
        data-theme={theme}
      >
        {menu && (
          <ContextMenu anchor={menu} close={() => setMenu(undefined)}>
            {menu.dialog ? (
              <>
                <b>{menu.dialog.getAttribute('aria-label')}</b>
                {active && p && dialog === 'task' && (
                  <>
                    <button
                      className="option"
                      onClick={() => void copyText(titleKey(p, active) + ' · ' + active.title)}
                    >
                      <Copy />
                      Copiar título e chave
                    </button>
                    <button
                      className="option"
                      onClick={() => void copyText(active.handoff || active.description || active.title)}
                    >
                      <Copy />
                      Copiar contexto
                    </button>
                    <hr />
                  </>
                )}
                <button
                  className="option"
                  onClick={() =>
                    menu.dialog
                      ?.querySelector<HTMLButtonElement>('header button[aria-label="Fechar"]')
                      ?.click()
                  }
                >
                  <X />
                  Fechar painel<kbd>Esc</kbd>
                </button>
              </>
            ) : menu.project ? (
              <>
                <b>
                  <ProjectIcon p={menu.project} />
                  {menu.project.name}
                </b>
                <button
                  className="option"
                  onClick={() => {
                    switchTo(menu.project!)
                    setDrawer(false)
                  }}
                >
                  <FolderKanban />
                  Abrir projeto
                </button>
                <button
                  className="option"
                  disabled={menu.project.locked}
                  onClick={() => projectAction(menu.project!, 'edit')}
                >
                  <Pencil />
                  Editar projeto
                </button>
                <button className="option" onClick={() => void copyText(menu.project!.key)}>
                  <Copy />
                  Copiar chave
                </button>
                <hr />
                {projectOptions(menu.project)}
              </>
            ) : menu.person ? (
              <>
                <b>
                  <Logo name={menu.person} size={17} />
                  {menu.person}
                </b>
                <button
                  className="option"
                  onClick={() => {
                    setAgent(menu.person!)
                    mineOnly(false)
                    go('Tarefas')
                    setDrawer(false)
                  }}
                >
                  <SquareKanban />
                  Ver tarefas
                </button>
                <button className="option" onClick={() => void copyText(menu.person!)}>
                  <Copy />
                  Copiar nome
                </button>
                <button className="option" onClick={() => manage('policy')}>
                  <UsersRound />
                  Permissões dos agentes
                </button>
              </>
            ) : (
              <>
                <b>{lane?.name || (menu.aside ? 'Projetos' : p?.name || 'Nexo')}</b>
                {p && !menu.aside && (
                  <>
                    <button
                      className="option"
                      disabled={p.locked}
                      onClick={() => create(lane?.status, lane?.id)}
                    >
                      <Plus />
                      {lane ? 'Adicionar nesta etapa' : 'Nova tarefa'}
                      {!lane && <kbd>⌘ N</kbd>}
                    </button>
                    <button className="option" onClick={() => show('search')}>
                      <Search />
                      Buscar tarefas<kbd>⌘ K</kbd>
                    </button>
                    <button className="option" onClick={() => manage('columns')}>
                      <Columns3 />
                      Configurar etapas
                    </button>
                    <button className="option" onClick={() => show('storage')}>
                      <HardDrive />
                      Worktrees e caches
                    </button>
                    <hr />
                  </>
                )}
                <button className="option" onClick={() => show('project')}>
                  <Folder />
                  Novo projeto
                </button>
                <button className="option" onClick={() => show('library')}>
                  <Archive />
                  Arquivo e lixeira<kbd>⇧ ⌘ L</kbd>
                </button>
                <hr />
                <button className="option" onClick={() => void refresh()}>
                  <RefreshCw />
                  Atualizar dados
                </button>
                <button className="option" onClick={() => show('settings')}>
                  <Settings />
                  Configurações<kbd>⌘ ,</kbd>
                </button>
              </>
            )}
          </ContextMenu>
        )}
        <Hints />
        {sidebar && (
          <aside
            onClick={(e) => {
              if (narrow && (e.target as HTMLElement).closest('button')) setDrawer(false)
            }}
          >
            <div className="brand">
              <img src="mark.svg" alt="" width="28" height="28" />
              Nexo
              <div className="spacer" />
              <button
                className="icon"
                aria-label="Recolher barra lateral"
                title="Recolher barra lateral"
                onClick={toggleSidebar}
              >
                <PanelLeft />
              </button>
            </div>
            <button className="search" aria-label="Buscar" onClick={() => show('search')} disabled={!p}>
              <Search />
              Buscar
              <kbd>
                <Command size={11} /> K
              </kbd>
            </button>
            <nav>
              {(
                [
                  ['Tarefas', SquareKanban],
                  ['Atividade', Activity],
                  ['Métricas', ChartNoAxesColumn],
                ] as const
              ).map(([name, Icon]) => (
                <button
                  key={name}
                  className={'nav-item ' + (page === name && !mine ? 'selected' : '')}
                  disabled={!p}
                  onClick={() => {
                    setAgent('')
                    mineOnly(false)
                    go(name)
                  }}
                >
                  <Icon />
                  {name}
                  {name === 'Tarefas' && p && <span className="nav-num">{tasks.length}</span>}
                </button>
              ))}
              <button
                className={'nav-item ' + (mine ? 'selected' : '')}
                disabled={!p}
                onClick={() => {
                  mineOnly(!mine)
                  setAgent('')
                  go('Tarefas')
                }}
              >
                <Inbox />
                Minhas tarefas
                <span className="nav-num">{tasks.filter((t) => needs(t, actor, data.desktopId)).length}</span>
              </button>
              <h4>
                Projetos
                <button
                  className="icon tiny"
                  title="Criar projeto"
                  aria-label="Criar projeto"
                  onClick={() => show('project')}
                >
                  <Plus />
                </button>
              </h4>
              {projects.map((x) => (
                <button
                  key={x.id}
                  data-project={x.id}
                  data-hint="Clique direito para editar, ocultar, arquivar ou excluir"
                  className={'nav-item project ' + (x.id === current ? 'current' : '')}
                  onClick={() => switchTo(x)}
                >
                  <ProjectIcon p={x} />
                  <span>{x.name}</span>
                  {x.locked ? (
                    <LockKeyhole size={12} className="end" />
                  ) : (
                    x.id === current && <span className="dot" />
                  )}
                </button>
              ))}
              <button className="nav-item muted" onClick={() => show('project')}>
                <Plus />
                Novo projeto
              </button>
              <button
                className="nav-item muted"
                onClick={() => show('library')}
                title="Ver projetos arquivados e ocultos, restaurar ou excluir itens para sempre"
              >
                <Trash2 />
                Ocultos e lixeira
              </button>
              {p && (
                <>
                  <h4>
                    Agentes e equipe
                    <button
                      className="icon tiny"
                      onClick={() => show('agent')}
                      aria-label="Novo agente"
                      title="Novo agente"
                    >
                      <Plus />
                    </button>
                  </h4>
                  {!agents.length && (
                    <button className="nav-item muted" onClick={() => show('agent')}>
                      <Plus />
                      Criar agente
                    </button>
                  )}
                  {agents.map((a) => (
                    <button
                      key={a}
                      data-agent={a}
                      className={'nav-item ' + (agent === a ? 'current' : '')}
                      onClick={() => {
                        setAgent(a === agent ? '' : a)
                        go('Tarefas')
                      }}
                    >
                      <Logo name={a} size={20} />
                      <span>{a}</span>
                      {activeSessions.some((s) => s.agent === a) && (
                        <i className="running" title="Sessão MCP ativa" />
                      )}
                      <span className="nav-num" title="Tarefas em aberto">
                        {tasks.filter((t) => t.assignee === a && t.status !== 'done').length}
                      </span>
                    </button>
                  ))}
                </>
              )}
            </nav>
            <div className="aside-bottom">
              {p && (
                <button
                  className="nav-item"
                  onClick={() => show('storage')}
                  title="Worktrees, caches e sugestões de limpeza deste projeto"
                >
                  <HardDrive />
                  Espaço no Mac
                </button>
              )}
              <button className="nav-item" onClick={() => show('health')}>
                <Radio />
                Sistema
              </button>
              <button className="nav-item" onClick={() => show('mcp')}>
                <Cable />
                Agentes MCP
              </button>
              <button className="nav-item" onClick={() => show('settings')}>
                <Settings />
                Configurações
              </button>
            </div>
            <button className="user" onClick={() => show('settings')}>
              <Logo name={!prefs.photo && actor === 'Você' && gh.login ? gh.login : actor} size={31} />
              <span>{actor === 'Você' && gh.login ? gh.login : actor}</span>
              <Ellipsis className="end" />
            </button>
          </aside>
        )}
        {sidebar && narrow && (
          <button aria-label="Fechar navegação" className="nav-cover" onClick={() => setDrawer(false)} />
        )}
        <main>
          <div className="top">
            {!sidebar && (
              <button className="icon" onClick={toggleSidebar} title="Mostrar barra lateral">
                <PanelLeft />
              </button>
            )}
            <Folder size={16} />
            Projetos
            {p && (
              <>
                <ChevronRight size={14} />
                <Pop
                  title="Escolher projeto"
                  align="left"
                  className="crumb"
                  button={
                    <>
                      <ProjectIcon p={p} />
                      <strong>{p.name}</strong>
                      <ChevronDown size={14} />
                    </>
                  }
                >
                  {projects.map((x) => (
                    <Option key={x.id} active={p.id === x.id} action={() => switchTo(x)}>
                      <ProjectIcon p={x} />
                      {x.name}
                    </Option>
                  ))}
                  <hr />
                  <button className="option" onClick={() => show('project')}>
                    <Plus />
                    Novo projeto
                  </button>
                </Pop>
                {sample(p) && <span className="example">Exemplo</span>}
              </>
            )}
            <div className="spacer" />
            <RequestMenu
              box={box}
              open={openRequest}
              projects={projects}
              showNotice={!dialog && !toast.text}
            />
            <button
              className="icon keys-open"
              onClick={() => show('keys')}
              title="Atalhos do teclado"
              aria-label="Atalhos do teclado"
            >
              <Keyboard />
            </button>
            <span
              title={online ? 'Atualizações do PostgreSQL ativas' : 'Tentando reconectar ao PostgreSQL'}
              className={'live ' + (online ? '' : 'disconnected')}
            >
              <i />
              {online ? 'Ao vivo' : 'Reconectando'}
            </span>
            <span className="divider" />
            {p && (
              <button className="github" onClick={() => show('github')}>
                {github(17)}
                <span>{p.repo || 'GitHub'}</span>
              </button>
            )}
            {p && (
              <button
                className="icon"
                title="Convidar pessoas, conectar agentes remotos e revisar acessos"
                aria-label="Compartilhar projeto"
                onClick={() => manage('members')}
              >
                <UsersRound />
              </button>
            )}
            {p && (
              <Pop title="Opções do projeto" className="icon" button={<Ellipsis />}>
                <button className="option" disabled={p.locked} onClick={() => projectAction(p, 'edit')}>
                  <Pencil />
                  Editar projeto
                </button>
                <button className="option" onClick={() => show('mcp')}>
                  <Cable />
                  Conectar agentes
                </button>
                <button className="option" onClick={() => show('storage')}>
                  <HardDrive />
                  Worktrees e caches
                </button>
                <button className="option" onClick={() => manage('columns')}>
                  <Columns3 />
                  Configurar etapas
                </button>
                <button className="option" onClick={() => manage('badges')}>
                  <Tag />
                  Gerenciar badges
                </button>
                <button className="option" onClick={() => manage('policy')}>
                  <UsersRound />
                  Permissões dos agentes
                </button>
                <button className="option" onClick={() => manage('audit')}>
                  <Activity />
                  Auditoria de acessos
                </button>
                <hr />
                {projectOptions(p)}
              </Pop>
            )}
          </div>
          {!online && (
            <div className="offline" role="alert">
              <WifiOff size={16} />
              Banco offline. Reconectando… <button onClick={() => show('connection')}>Ver conexão</button>
            </div>
          )}
          {online && data.syncError && (
            <div className="offline" role="alert">
              Falha ao sincronizar eventos do GitHub.
              <button onClick={() => show('github')}>Ver GitHub</button>
            </div>
          )}
          {p ? (
            <div className="work">
              <div className="page-title">
                <h1>{mine && page === 'Tarefas' ? 'Minhas tarefas' : page}</h1>
                {p.locked && (
                  <button
                    className="attention"
                    onClick={() =>
                      run('update_project', { projectId: p.id, actor, version: p.version, locked: false })
                    }
                  >
                    <LockKeyhole size={14} />
                    Desbloquear
                  </button>
                )}
                {page === 'Tarefas' && (
                  <div className="progress" title={progress + '% das tarefas concluídas'}>
                    <div className="progress-bar">
                      <i style={{ width: progress + '%' }} />
                    </div>
                    <strong>{progress}%</strong>
                    <span>
                      {done} de {tasks.length} concluídas
                    </span>
                  </div>
                )}
                <div className="spacer" />
                {activeSessions.length > 0 && (
                  <Pop
                    title="Sessões ativas"
                    className="session-count"
                    button={
                      <>
                        <i className="running" />
                        {activeSessions.length}{' '}
                        {activeSessions.length === 1 ? 'sessão ativa' : 'sessões ativas'}
                        <ChevronDown size={13} />
                      </>
                    }
                  >
                    <b>Em execução</b>
                    {activeSessions.map((s) => {
                      const item = tasks.find((t) => t.id === s.taskId)
                      return (
                        item && (
                          <button
                            key={s.id}
                            className="option session-task"
                            onClick={() => {
                              focusSessions(true)
                              setId(item.id)
                              show('task')
                            }}
                          >
                            <Logo name={s.agent} />
                            <span>
                              <strong>
                                {s.agent} · {titleKey(p, item)}
                              </strong>
                              <small>{item.title}</small>
                            </span>
                          </button>
                        )
                      )
                    })}
                    <hr />
                    <button className="option" onClick={() => show('mcp')}>
                      <Cable />
                      Conectar agentes
                    </button>
                  </Pop>
                )}
                <button className="btn primary new" disabled={p.locked} onClick={() => create()}>
                  <Plus />
                  Nova tarefa<kbd>C</kbd>
                </button>
              </div>
              {page === 'Tarefas' && tasks.length === 0 && (
                <div className="first-steps">
                  <div>
                    <strong>Comece em {p.name}</strong>
                    <small>
                      {p.description || 'Defina a primeira entrega e escolha quem vai assumir o trabalho.'}
                    </small>
                  </div>
                  <div className="row">
                    <button className="btn" onClick={() => create()}>
                      <Plus />
                      Criar tarefa
                    </button>
                    <button className="btn" onClick={() => show('mcp')}>
                      <Cable />
                      Conectar agente
                    </button>
                    <button className="btn" onClick={() => show('github')}>
                      {github(16)}
                      {p.repo ? 'Importar issues' : 'Vincular GitHub'}
                    </button>
                  </div>
                </div>
              )}
              {page === 'Tarefas' && (
                <Board
                  notify={message}
                  key={p.id}
                  prefs={prefs}
                  save={save}
                  mine={mine}
                  resetMine={() => mineOnly(false)}
                  manage={() => manage('columns')}
                  {...{
                    p,
                    tasks,
                    run,
                    open,
                    create,
                    actor,
                    agent,
                    setAgent,
                    agents,
                    noteCounts: data.noteCounts || {},
                  }}
                />
              )}
              {page === 'Métricas' && (
                <Stats
                  p={p}
                  open={(id) => {
                    setId(id)
                    show('task')
                  }}
                  tasks={tasks}
                  fail={(s) => message(s, true)}
                />
              )}
              {page === 'Atividade' && (
                <Timeline
                  tasks={tasks}
                  p={p}
                  data={data.activity}
                  open={(id) => {
                    setId(id)
                    show('task')
                  }}
                />
              )}
            </div>
          ) : (
            <Empty
              icon={FolderKanban}
              title={data.projects.length ? 'Nenhum projeto visível' : 'Crie seu primeiro projeto'}
            >
              <p>Organize as tarefas e conecte os agentes pelo MCP.</p>
              <button className="btn primary" onClick={() => show('project')}>
                <Plus />
                Novo projeto
              </button>
              {data.projects.length > 0 && (
                <button className="btn" onClick={() => show('library')}>
                  <Archive />
                  Ver projetos arquivados e ocultos
                </button>
              )}
            </Empty>
          )}
        </main>
        {p && dialog === 'storage' && (
          <StoragePanel
            key={p.id}
            p={p}
            signal={
              data.activity.find(
                (a) =>
                  a.actor !== 'Você' &&
                  (a.action.startsWith('sugeriu a limpeza') || a.action.startsWith('criou a worktree')),
              )?.id
            }
            desktop={init.desktop}
            close={close}
          />
        )}
        {dialog === 'health' && (
          <MonitorPanel init={init} close={close} sound={prefs.sound !== false} save={save} />
        )}
        {dialog === 'library' && (
          <Library projects={data.projects} select={switchTo} {...{ prefs, save, close, run, actor }} />
        )}
        {p && dialog === 'admin' && <Admin {...{ p, initial, actor, run, close, init }} />}
        {target && dialog === 'trash' && <Confirm target={target} {...{ close, run, actor }} />}
        {target && dialog === 'archive' && (
          <Overlay title="Arquivar projeto?" locked={archiving} close={close}>
            <div className="form">
              <p>
                <strong>{target.name}</strong> sairá da lista de projetos ativos de toda a equipe. As sessões
                e os cronômetros serão interrompidos.
              </p>
              <p>As tarefas e o histórico serão preservados. Desarquive em Ocultos e lixeira para retomar.</p>
              <footer>
                <button className="btn" disabled={archiving} onClick={close}>
                  Cancelar
                </button>
                <button
                  className="btn primary"
                  disabled={archiving}
                  onClick={async () => {
                    setArchiving(true)
                    const r = await run(
                      'update_project',
                      { projectId: target.id, version: target.version, actor, archived: true },
                      'Projeto arquivado',
                    )
                    setArchiving(false)
                    if (r) close()
                  }}
                >
                  <Archive />
                  Arquivar projeto
                </button>
              </footer>
            </div>
          </Overlay>
        )}
        {(dialog === 'project' || dialog === 'edit') && (
          <ProjectForm
            p={dialog === 'edit' ? target || p : undefined}
            select={switchTo}
            {...{ gh, run, actor, close }}
          />
        )}
        {p && dialog === 'task' && (!id || active) && (
          <TaskView
            key={id}
            sessionsFirst={sessionsFirst}
            columnId={columnId}
            {...{ p, t: active, stage, agents, run, actor, close }}
            noteCount={data.noteCounts?.[id] || 0}
            eventId={data.activity.find((a) => a.taskId === id)?.id}
          />
        )}
        {p && dialog === 'search' && <Find {...{ p, tasks, open, close, jump: jumpTo }} />}
        {p && dialog === 'github' && (
          <GitHubPanel {...{ p, gh, close, run }} edit={() => show('edit')} recheck={githubCheck} />
        )}
        {dialog === 'mcp' && <MCP {...{ p, init, close, agent, run, online }} />}
        {dialog === 'agent' && p && <AgentForm p={p} close={close} run={run} />}
        {['settings', 'keys', 'connection'].includes(dialog) && (
          <Preferences
            initial={dialog === 'settings' ? 'profile' : dialog}
            {...{ prefs, init, save, close }}
            projects={data.projects}
          />
        )}
        {toast.error && (modal && dialog ? createPortal(alert, modal) : alert)}
        {/* Sempre montada: leitores de tela só anunciam mudanças em regiões que já existiam. */}
        <div role="status" aria-live="polite">
          {!toast.error && alert}
        </div>
      </div>
    </Workspace.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
