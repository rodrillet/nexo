import type { Project, Session, Task } from '../server/types'
import {
  Activity,
  Bell,
  Cable,
  ChartNoAxesColumn,
  ClipboardList,
  Command,
  Ellipsis,
  HardDrive,
  Inbox,
  UserRound,
  LockKeyhole,
  PanelLeft,
  Plus,
  Radio,
  Search,
  Settings,
  SquareKanban,
  Trash2,
} from './icons'
import { Logo, ProjectIcon, titleKey } from './ui'
import './agents.css'
import { needs, requested } from './task-card'

type Page = 'Tarefas' | 'Atividade' | 'Métricas' | 'Memória' | 'Caixa de entrada'

export interface SidebarProps {
  /** Gaveta em telas estreitas: um clique num botão fecha a navegação. */
  narrow: boolean
  setDrawer: (open: boolean) => void
  toggleSidebar: () => void
  show: (
    dialog: 'search' | 'project' | 'library' | 'agent' | 'storage' | 'health' | 'mcp' | 'settings',
  ) => void
  /** Projeto aberto. */
  p: Project | undefined
  page: Page
  go: (page: Page) => void
  mine: boolean
  mineOnly: (mine: boolean) => void
  agent: string
  setAgent: (agent: string) => void
  tasks: Task[]
  /** Visões salvas e favoritos do projeto aberto. */
  saved?: React.ReactNode
  /** Itens da caixa de entrada que bloqueiam um agente. */
  inbox: number
  actor: string
  desktopId: string | undefined
  projects: Project[]
  current: string
  switchTo: (project: Project) => void
  agents: string[]
  activeSessions: Session[]
  photo: string | null | undefined
  login: string | undefined
}

/** Barra lateral: busca, páginas, projetos, agentes e atalhos do sistema. */
export function Sidebar({
  narrow,
  setDrawer,
  toggleSidebar,
  show,
  p,
  page,
  go,
  mine,
  mineOnly,
  agent,
  setAgent,
  tasks,
  saved,
  inbox,
  actor,
  desktopId,
  projects,
  current,
  switchTo,
  agents,
  activeSessions,
  photo,
  login,
}: SidebarProps) {
  const pending = tasks.filter((t) => requested(t, desktopId)).length
  return (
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
        <button
          className={'nav-item ' + (page === 'Caixa de entrada' ? 'selected' : '')}
          disabled={!p}
          onClick={() => {
            setAgent('')
            mineOnly(false)
            go('Caixa de entrada')
          }}
        >
          <Inbox />
          Caixa de entrada
          {inbox > 0 && <span className="nav-num nav-alert">{inbox > 99 ? '99+' : inbox}</span>}
        </button>
        {(
          [
            ['Tarefas', SquareKanban],
            ['Atividade', Activity],
            ['Métricas', ChartNoAxesColumn],
            ['Memória', ClipboardList],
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
          <UserRound />
          Minhas tarefas
          <span className="nav-num">{tasks.filter((t) => needs(t, actor, desktopId)).length}</span>
        </button>
        {pending > 0 && (
          <button
            className="nav-item needs-nav"
            onClick={() => {
              mineOnly(false)
              setAgent('')
              go('Tarefas')
              // A faixa fica no topo do quadro, que pode ainda estar montando.
              setTimeout(() => document.getElementById('needs-you')?.scrollIntoView({ block: 'nearest' }), 60)
            }}
          >
            <Bell />
            Precisa de você
            <span className="nav-num">{pending}</span>
          </button>
        )}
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
        {saved}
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
            {agents.map((a) => {
              // O que o agente faz agora: sessão viva, tarefa, modelo e há quanto tempo.
              const live = activeSessions.find((s) => s.agent === a)
              const doing = live && tasks.find((t) => t.id === live.taskId)
              const key = doing && p ? titleKey(p, doing) : ''
              const since = live
                ? Math.max(1, Math.round((Date.now() - Date.parse(live.startedAt)) / 60000))
                : 0
              return (
                <button
                  key={a}
                  data-agent={a}
                  className={'nav-item agent-item ' + (agent === a ? 'current' : '')}
                  title={
                    doing
                      ? `${a} executa ${key} · ${doing.title}${live.model ? ' · ' + live.model : ''} · há ${since} min`
                      : `${a} · sem sessão ativa`
                  }
                  onClick={() => {
                    setAgent(a === agent ? '' : a)
                    go('Tarefas')
                  }}
                >
                  <Logo name={a} size={20} />
                  <span className="agent-name">
                    <span>{a}</span>
                    {doing && (
                      <small>
                        {key} · {doing.title}
                      </small>
                    )}
                  </span>
                  {live && <i className="running" title="Sessão MCP ativa" />}
                  <span className="nav-num" title="Tarefas em aberto">
                    {tasks.filter((t) => t.assignee === a && t.status !== 'done').length}
                  </span>
                </button>
              )
            })}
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
        <Logo name={!photo && actor === 'Você' && login ? login : actor} size={31} />
        <span>{actor === 'Você' && login ? login : actor}</span>
        <Ellipsis className="end" />
      </button>
    </aside>
  )
}
