import { useInbox, RequestNotice } from './inbox'
import { AttentionBox, urgent } from './attention'
import { SavedLists } from './saved'
import { BoardSkeleton, useSlow } from './skeleton'
import type { SavedView } from './views'
import { parseLink, taskLink, projectLink, nativeNotice } from './links'
import type { PendingRequest } from '../server/attention'
import { ContextMenu, type Anchor } from './context-menu'
import { Library, Confirm } from './management'
import { Admin, type ProjectTab } from './admin'
import { MonitorPanel } from './monitor'
import { Archive, Copy, LockKeyhole, Trash2, UsersRound, Columns3, Settings2 } from './icons'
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
  priorities,
  useTheme,
  systemTheme,
} from './ui'
import { ProjectForm, TaskView, Find } from './editors'
import { keysOf, type Command } from './commands'
import { inverse, type UndoStep } from './undo'
import { MCP, GitHubPanel } from './panels'
import { Settings as Preferences, Setup } from './setup'
import { Workspace, native, copy } from './controls'
import { AgentForm } from './task-flow'
import { Stats, Timeline } from './insights'
import { MemoryPage } from './memory'
import type { GitEvent } from '../server/github-events'
import { Board } from './board'
import { useShortcuts } from './shortcuts'
import { Sidebar } from './sidebar'
import './tokens.css'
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
type Page = 'Tarefas' | 'Atividade' | 'Métricas' | 'Memória' | 'Caixa de entrada'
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
  // Visão salva em uso e a que o quadro ainda precisa aplicar.
  const [viewId, setViewId] = useState(''),
    [applied, setApplied] = useState<SavedView>()
  const [page, go] = useState<Page>('Tarefas'),
    [dialog, setDialog] = useState<Dialog>(''),
    [palette, setPalette] = useState(false),
    [stage, setStage] = useState<Stage>('todo'),
    [id, setId] = useState(''),
    [agent, setAgent] = useState('')
  // A paleta fica fora de `dialog` para abrir sobre o detalhe da tarefa sem fechá-lo.
  // Cartão em foco quando a paleta abre: os comandos de tarefa valem para ele sem abrir o detalhe.
  const [focused, setFocused] = useState('')
  const show = (next: Dialog) => {
    if (next !== 'search') return setDialog(next)
    setFocused(
      (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-card]')?.dataset.card ?? '',
    )
    setPalette(true)
  }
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
  // Projeto pedido que ainda não chegou: depois de 300 ms o quadro mostra a forma do conteúdo.
  const [arriving, setArriving] = useState('')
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
  const slow = useSlow(!!arriving && arriving !== current)
  // Abertura lenta (banco remoto): a forma da janela aparece no lugar da barra de carga.
  const booting = useSlow(!data && !error)
  // Valor estável: toasts e menus do App não re-renderizam todos os consumidores do quadro.
  const workspace = useMemo(
    () => ({
      recipients: data?.recipients || [],
      desktopId: data?.desktopId,
      project: p!,
      tasks,
      agents: data?.agents || [],
      sessions: data?.sessions || [],
      rules: (data?.rules || []).filter((r) => r.projectId === p?.id),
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
      return action
        ? [{ text: action + ' · ' + titleKey(p, t) + ' · ' + t.title, link: taskLink(p.key, t.number) }]
        : []
    })
    if (changes.length) {
      const one = changes.length === 1
      const text = one ? changes[0].text : changes.length + ' atualizações no quadro'
      if (prefs.sound !== false)
        native('nexoNotify', nativeNotice(text, one ? changes[0].link : projectLink(p.key)))
      if (!document.querySelector('dialog[open]')) message(text)
    }
  }, [data, p, prefs.sound])
  // Desfazer: passos da última ação, válidos enquanto o aviso está na tela (5 s).
  const [undo, setUndo] = useState<UndoStep[]>()
  const undoing = useRef<UndoStep[]>([])
  const pendingUndo = useRef(false)
  function hold(ms: number) {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setToast({ text: '', error: false })
      setUndo(undefined)
      pendingUndo.current = false
    }, ms)
  }
  function message(text: string, error = false) {
    setToast({ text, error })
    if (error) {
      setUndo(undefined)
      pendingUndo.current = false
    }
    hold(error ? 7500 : pendingUndo.current ? 5000 : 2800)
  }
  async function revert() {
    const steps = undo
    if (!steps?.length) return
    setUndo(undefined)
    pendingUndo.current = false
    try {
      // Cada passo usa a versão devolvida pela ação: se a tarefa mudou depois, o servidor recusa.
      for (const s of [...steps].reverse())
        await call(s.op, { taskId: s.taskId, version: s.version, actor, ...s.fields })
      await refresh()
      message(steps.length === 1 ? 'Ação desfeita' : steps.length + ' ações desfeitas')
    } catch {
      void refresh()
      message('Não deu para desfazer: a tarefa mudou nesse meio-tempo.', true)
    }
  }
  const etagFor = useRef<{ project?: string; etag?: string }>({})
  async function refresh() {
    const token = ++revision.current
    try {
      const projectId = chosen.current || undefined
      // Sem pedido pendente, o servidor pode responder só que nada mudou.
      const etag =
        !jump.current && !linked.current && etagFor.current.project === projectId
          ? etagFor.current.etag
          : undefined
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
      setArriving('')
      if (openAfter.current) {
        const target = info.tasks.find((t) => t.id === openAfter.current)
        openAfter.current = undefined
        if (target) open(target)
      }
      if (linked.current?.raw) {
        // Link recebido antes do primeiro snapshot: resolve agora que há projetos.
        const { raw } = linked.current
        linked.current = undefined
        void openLink(raw, info.projects)
      } else if (linked.current?.projectId === project) {
        const { number } = linked.current
        linked.current = undefined
        const target = info.tasks.find((t) => t.number === number)
        if (target && !document.querySelector('dialog[open]')) open(target)
        else if (!target) message('Tarefa do link não encontrada neste projeto.', true)
      }
      if (jump.current?.projectId === project) {
        const pending = jump.current
        jump.current = undefined
        const target = info.tasks.find(
          (t) => t.id === pending.taskId && (!pending.id || t.requestId === pending.id),
        )
        if (target && !document.querySelector('dialog[open]')) open(target)
        else message('O pedido mudou ou foi resolvido. Confira as pendências.')
      }
      fail('')
      setOnline(live.current)
    } catch (e) {
      if (token !== revision.current) return
      jump.current = undefined
      linked.current = undefined
      setArriving('')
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
      // Guarda a mudança inversa antes de gravar; ações em lote acumulam até a última.
      const before = typeof own === 'string' ? tasks.find((t) => t.id === own) : undefined
      const back =
        before && op === 'update_task'
          ? inverse(
              input as Record<string, unknown>,
              before,
              tasks.filter((t) => (t.columnId || t.status) === (before.columnId || before.status)),
            )
          : before && op === 'trash_task'
            ? {}
            : undefined
      const value = await call<T>(op, input)
      const next = (value as { version?: unknown } | undefined)?.version
      if (back && before && typeof next === 'number')
        undoing.current.push({
          op: op === 'trash_task' ? 'restore_task' : 'update_task',
          taskId: before.id,
          version: next,
          fields: back,
        })
      if (reload) {
        pendingUndo.current = undoing.current.length > 0
        setUndo(pendingUndo.current ? undoing.current : undefined)
        undoing.current = []
      }
      const made = op === 'create_task' && (value as { id?: unknown } | undefined)?.id
      if (typeof made === 'string') ownEdits.current.set(made, Date.now())
      if (op === 'trash_project' && (input as { projectId: string }).projectId === current) {
        chosen.current = projects.find((x) => x.id !== current)?.id || ''
        void save({ last: chosen.current || undefined })
      }
      if (reload && !['github_repos', 'github_status'].includes(op)) await refresh()
      if (text) message(text)
      else if (pendingUndo.current)
        message(before ? titleKey(p!, before) + ' atualizada' : 'Tarefa atualizada')
      return value
    } catch (e) {
      undoing.current = []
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
  // Deep link nexo://task/NEX-12 ou nexo://project/NEX, vindo do macOS ou de uma notificação.
  const linked = useRef<{ raw?: string; projectId?: string; number?: number } | undefined>(undefined)
  async function openLink(raw: unknown, projects = data?.projects) {
    const link = parseLink(raw)
    if (!link) return
    if (!projects) {
      linked.current = { raw: raw as string }
      return
    }
    if (document.querySelector('dialog[open]'))
      return message('Feche o painel atual para abrir o link.', true)
    if (link.view !== undefined) {
      const saved = prefs.saved?.find((v) => v.id === link.view)
      if (!saved) return message('Visão não encontrada neste Mac.', true)
      const home = saved.projectId ? projects.find((x) => x.id === saved.projectId && !x.archived) : p
      if (!home) return message('O projeto desta visão não está disponível.', true)
      return applyView(saved, home)
    }
    const project = projects.find((x) => x.key === link.key && !x.archived)
    if (!project) return message('Projeto ' + link.key + ' não encontrado.', true)
    if (
      prefs.hidden?.includes(project.id) &&
      !(await save({ hidden: prefs.hidden.filter((id) => id !== project.id) }))
    )
      return
    setDrawer(false)
    if (link.number) linked.current = { projectId: project.id, number: link.number }
    switchTo(project)
  }
  const follow = useRef(openLink)
  follow.current = openLink
  useEffect(() => {
    const receive = (e: Event) => void follow.current((e as CustomEvent).detail)
    // O detalhe da tarefa pede o painel do GitHub sem conhecer o estado da janela.
    const linkRepo = () => setDialog('github')
    window.addEventListener('nexo-open', receive)
    window.addEventListener('nexo-github', linkRepo)
    return () => {
      window.removeEventListener('nexo-open', receive)
      window.removeEventListener('nexo-github', linkRepo)
    }
  }, [])
  function applyView(v: SavedView, home = p) {
    if (!home) return
    setViewId(v.id)
    setApplied(v)
    if (home.id !== p?.id) return switchTo(home)
    setAgent('')
    mineOnly(false)
    go('Tarefas')
  }
  function switchTo(next: Project, request?: PendingRequest) {
    jump.current = request
    if (next.id !== p?.id) setArriving(next.id)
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
  useShortcuts({
    ready,
    p,
    collapsed: prefs.collapsed,
    narrow,
    drawer,
    setDrawer,
    show,
    go,
    setAgent,
    mineOnly,
    create,
    toggleSidebar,
    message,
    taskOpen: dialog === 'task',
    palette,
  })
  const active = tasks.find((t) => t.id === id)
  const progress = tasks.length ? Math.round((done / tasks.length) * 100) : 0
  const alert = toast.text ? (
    <div
      role={toast.error ? 'alert' : 'status'}
      className={'toast ' + (toast.error ? 'error' : '')}
      // Sob o ponteiro ou em foco o aviso espera, para dar tempo de desfazer.
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => hold(2500)}
      onFocus={() => clearTimeout(timer.current)}
      onBlur={() => hold(2500)}
    >
      {toast.error ? <CircleAlert aria-hidden /> : <Check aria-hidden />}
      {toast.text}
      {undo && !toast.error && (
        <button className="toast-undo" onClick={() => void revert()}>
          Desfazer<kbd>⌘ Z</kbd>
        </button>
      )}
      <button className="icon" aria-label="Fechar aviso" onClick={() => setToast({ text: '', error: false })}>
        <X />
      </button>
    </div>
  ) : null
  // ⌘Z desfaz a última ação enquanto o aviso está na tela, fora de campos de texto.
  const revertNow = useRef(revert)
  revertNow.current = revert
  useEffect(() => {
    if (!undo) return
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return
      if ((e.target as HTMLElement).closest('input,textarea,[contenteditable]')) return
      e.preventDefault()
      void revertNow.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [undo])
  // Avisos precisam ficar dentro do diálogo aberto, que está na camada de cima.
  // Lê o DOM depois do commit, quando o diálogo desta renderização já existe.
  const [modal, setModal] = useState<Element | null>(null)
  const inDialog = !!toast.text
  useLayoutEffect(() => {
    setModal(inDialog ? (Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? null) : null)
  }, [toast, dialog, inDialog])
  if (init && !init.configured)
    return (
      <div className="app onboarding" data-theme={theme}>
        <Setup init={init} first />
      </div>
    )
  if (!data && !error && booting)
    return (
      <div className="app boot" data-theme={init ? theme : systemTheme()}>
        <aside className="sk-side" aria-hidden>
          <img src="mark.svg" width="28" alt="" />
          {[70, 55, 62, 48, 0, 66, 58].map((w, i) =>
            w ? <div key={i} className="sk sk-line" style={{ width: w + '%' }} /> : <hr key={i} />,
          )}
        </aside>
        <main className="work">
          <BoardSkeleton />
        </main>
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
  // Comandos da paleta: navegação, criação, ações na tarefa aberta e exibição.
  const commands: Command[] = []
  if (p) {
    const target = dialog === 'task' ? active : tasks.find((t) => t.id === focused)
    if (target && !target.locked && !p.locked) {
      const change = (fields: object, text: string) =>
        void run('update_task', { taskId: target.id, version: target.version, actor, ...fields }, text)
      const key = titleKey(p, target)
      const add = (name: string, words: string, act: () => void) =>
        commands.push({ id: 'task:' + name, group: 'Nesta tarefa · ' + key, name, words, run: act })
      for (const c of p.columns)
        if (c.id !== (target.columnId || target.status))
          add('Mover para ' + c.name, 'etapa coluna', () =>
            change(
              {
                status: c.status,
                columnId: c.id,
                beforeId: null,
                completeSteps: c.status === 'done' || undefined,
              },
              key + ' movida para ' + c.name,
            ),
          )
      for (const name of agents)
        if (name !== target.assignee)
          add('Atribuir a ' + name, 'responsável agente', () =>
            change({ assignee: name }, key + ' atribuída a ' + name),
          )
      if (target.assignee)
        add('Deixar sem responsável', 'atribuir remover', () =>
          change({ assignee: null }, key + ' sem responsável'),
        )
      for (const [level, name] of Object.entries(priorities))
        if (level !== target.priority)
          add('Prioridade ' + name.toLowerCase(), 'prioridade', () =>
            change({ priority: level }, key + ' com prioridade ' + name.toLowerCase()),
          )
      // PR mais recente vinculado à tarefa, aberto no navegador.
      const pr = (data?.git || [])
        .filter((e) => e.taskId === target.id && e.kind === 'pr')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      if (pr)
        add('Abrir PR ' + pr.ref, 'pull request github navegador', () => {
          // Clique num link real: o app só abre fora endereços https vindos de link clicado.
          const a = Object.assign(document.createElement('a'), {
            href: pr.url,
            target: '_blank',
            rel: 'noreferrer',
          })
          a.click()
        })
      add('Copiar chave', 'copiar código', () => void copy(key).then(() => message('Chave copiada')))
      add(
        'Copiar link nexo://',
        'copiar endereço deep link',
        () => void copy('nexo://' + taskLink(p.key, target.number)).then(() => message('Link copiado')),
      )
    }
    const nav = (name: string, act: () => void, keys = keysOf(name), words = '') =>
      commands.push({ id: 'go:' + name, group: 'Ir para', name, keys, words, run: act })
    const page = (next: Page, mineFirst = false) => {
      setDialog('')
      setAgent('')
      mineOnly(mineFirst)
      go(next)
    }
    nav('Tarefas', () => page('Tarefas'), keysOf('Ir para Tarefas'), 'quadro kanban lista')
    nav('Atividade', () => page('Atividade'), keysOf('Ir para Atividade'), 'histórico linha do tempo')
    nav('Métricas', () => page('Métricas'), keysOf('Ir para Métricas'), 'tokens custo ciclo')
    nav('Memória', () => page('Memória'), keysOf('Ir para Memória'), 'notas decisões contexto procedimentos')
    nav('Minhas tarefas', () => page('Tarefas', true), 'G I', 'pedidos para mim')
    nav('Caixa de entrada', () => page('Caixa de entrada'), 'G E', 'atenção pendências adiar inbox')
    nav('Configurações', () => show('settings'), keysOf('Configurações'), 'preferências tema')
    nav('Agentes MCP', () => show('mcp'), keysOf('Agentes MCP'), 'conectar agente')
    nav('Ocultos e lixeira', () => show('library'), keysOf('Ocultos e lixeira'), 'arquivo')
    nav('Atalhos do teclado', () => show('keys'), undefined, 'ajuda teclas')
    nav('Configurações do projeto', () => manage('columns'), undefined, 'etapas badges acessos')
    nav('GitHub do projeto', () => show('github'), undefined, 'repositório pull request')
    commands.push(
      {
        id: 'new:task',
        group: 'Criar',
        name: 'Nova tarefa',
        keys: keysOf('Nova tarefa'),
        run: () => create(),
      },
      {
        id: 'new:project',
        group: 'Criar',
        name: 'Novo projeto',
        keys: keysOf('Novo projeto'),
        run: () => show('project'),
      },
    )
    for (const x of projects)
      if (x.id !== p.id)
        commands.push({
          id: 'project:' + x.id,
          group: 'Projetos',
          name: 'Abrir ' + x.name,
          words: x.key + ' projeto trocar',
          run: () => switchTo(x),
        })
    for (const [value, name] of [
      ['dark', 'Tema escuro'],
      ['light', 'Tema claro'],
      ['system', 'Tema do sistema'],
    ] as const)
      commands.push({
        id: 'theme:' + value,
        group: 'Exibição',
        name,
        words: 'aparência',
        run: () => void save({ theme: value }),
      })
    commands.push(
      {
        id: 'density',
        group: 'Exibição',
        name: prefs.density === 'compact' ? 'Densidade confortável' : 'Densidade compacta',
        words: 'quadro cartão',
        run: () => void save({ density: prefs.density === 'compact' ? 'normal' : 'compact' }),
      },
      {
        id: 'contrast',
        group: 'Exibição',
        name: prefs.contrast === 'high' ? 'Contraste normal' : 'Contraste alto',
        run: () => void save({ contrast: prefs.contrast === 'high' ? 'normal' : 'high' }),
      },
      {
        id: 'sidebar',
        group: 'Exibição',
        name: sidebar ? 'Recolher barra lateral' : 'Mostrar barra lateral',
        keys: keysOf('Recolher barra lateral'),
        run: toggleSidebar,
      },
    )
  }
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
        data-contrast={prefs.contrast || 'normal'}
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
          <Sidebar
            narrow={narrow}
            setDrawer={setDrawer}
            toggleSidebar={toggleSidebar}
            show={show}
            p={p}
            page={page}
            go={go}
            mine={mine}
            mineOnly={mineOnly}
            agent={agent}
            setAgent={setAgent}
            tasks={tasks}
            inbox={box.items.filter(urgent).length}
            saved={
              p && (
                <SavedLists
                  {...{ p, tasks, prefs, save, viewId, applyView }}
                  leaveView={() => setViewId('')}
                  openTask={open}
                  notify={message}
                />
              )
            }
            actor={actor}
            desktopId={data.desktopId}
            projects={projects}
            current={current}
            switchTo={switchTo}
            agents={agents}
            activeSessions={activeSessions}
            photo={prefs.photo}
            login={gh.login}
          />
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
                <ChevronRight size={14} />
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
              </>
            )}
            <div className="spacer" />
            {p && (
              <>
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
              </>
            )}
            <RequestNotice box={box} open={openRequest} showNotice={!dialog && !toast.text} />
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
                {/* Etapas, badges, agentes, acessos e auditoria vivem nas abas de um só painel. */}
                <button className="option" onClick={() => manage('columns')}>
                  <Settings2 />
                  Configurações do projeto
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
            <div className={'work' + (slow ? ' arriving' : '')} aria-busy={slow}>
              {slow && <BoardSkeleton />}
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
                  openId={dialog === 'task' ? id : undefined}
                  viewId={viewId}
                  setViewId={setViewId}
                  applied={applied}
                  consumed={() => setApplied(undefined)}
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
              {page === 'Caixa de entrada' && (
                <AttentionBox
                  items={box.items}
                  mark={(input) => box.mark(input).catch((e: Error) => message(e.message, true))}
                  run={run}
                  actor={actor}
                  refresh={() => void box.check().catch(() => {})}
                  board={() => go('Tarefas')}
                  open={(item) =>
                    void openRequest({ ...item, id: item.kind === 'request' ? item.signal : '' })
                  }
                />
              )}
              {page === 'Memória' && (
                <MemoryPage
                  key={p.id}
                  p={p}
                  run={run}
                  actor={actor}
                  signal={data.activity[0]?.id}
                  notify={message}
                  openTask={(id) => {
                    const task = tasks.find((t) => t.id === id)
                    if (task) open(task)
                  }}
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
            mode={prefs.detail}
            setMode={(detail) => void save({ detail })}
            noteCount={data.noteCounts?.[id] || 0}
            eventId={data.activity.find((a) => a.taskId === id)?.id}
          />
        )}
        {p && palette && (
          <Find
            {...{ p, tasks, open, jump: jumpTo, commands }}
            close={() => setPalette(false)}
            quickCreate={(title) =>
              void run(
                'create_task',
                { projectId: p.id, title: title.slice(0, 512), status: 'todo', actor },
                'Tarefa criada',
              )
            }
          />
        )}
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
        {inDialog && modal && dialog ? createPortal(alert, modal) : toast.error && alert}
        {/* Sempre montada: leitores de tela só anunciam mudanças em regiões que já existiam. */}
        <div role="status" aria-live="polite">
          {!toast.error && !(inDialog && modal && dialog) && alert}
        </div>
      </div>
    </Workspace.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
