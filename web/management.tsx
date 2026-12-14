import { useEffect, useState } from 'react'
import type { Access } from '../server/access'
import type { Health } from '../server/health'
import {
  providers,
  stages,
  type Project,
  type Task,
  type Trash,
  type Stage,
  type Column,
} from '../server/types'
import { call, Logo, Overlay, ProjectIcon, stageNames, time, type Run, type Prefs, type Init } from './ui'
import { Select, Colors, native, useWorkspace, palette } from './controls'
import {
  Archive,
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy as CopyGlyph,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Timer,
  Trash2,
  UsersRound,
  X,
  Tag,
  Columns3,
  Inbox,
} from './icons'
type Base = { run: Run; actor: string; close: () => void }
type Row = Task | Project
export function Confirm({
  target,
  close,
  run,
  actor,
  permanent = false,
  after,
}: { target: Row; permanent?: boolean; after?: () => void } & Base) {
  const [busy, B] = useState(false),
    [confirm, C] = useState('')
  const project = 'key' in target,
    name = project ? target.name : target.title
  return (
    <Overlay
      locked={busy}
      title={permanent ? 'Excluir definitivamente?' : 'Mover para a lixeira?'}
      close={close}
    >
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || (permanent && confirm !== 'EXCLUIR')) return
          B(true)
          const r = await run(
            project
              ? permanent
                ? 'purge_project'
                : 'trash_project'
              : permanent
                ? 'purge_task'
                : 'trash_task',
            {
              actor,
              version: target.version,
              ...(project ? { projectId: target.id } : { taskId: target.id }),
              ...(permanent ? { confirm: true } : {}),
            },
            permanent ? 'Exclusão concluída' : 'Movido para a lixeira',
          )
          B(false)
          if (r) {
            close()
            after?.()
          }
        }}
      >
        <p>
          <strong>{name}</strong>
          {project ? ' inclui todas as tarefas e sessões deste projeto.' : ''}
        </p>
        <p>
          {permanent
            ? 'Esta ação é irreversível. O histórico do item será apagado.'
            : 'Você pode restaurar o conteúdo em Projetos ocultos e lixeira.'}{' '}
          Os dados no GitHub ficam intactos.
        </p>
        {permanent && (
          <label>
            Digite EXCLUIR para confirmar
            <input autoComplete="off" value={confirm} onChange={(e) => C(e.target.value)} />
          </label>
        )}
        <footer>
          <button type="button" className="btn" onClick={close} disabled={busy}>
            Cancelar
          </button>
          <button className="btn destructive" disabled={busy || (permanent && confirm !== 'EXCLUIR')}>
            <Trash2 />
            {permanent ? 'Excluir para sempre' : 'Mover para a lixeira'}
          </button>
        </footer>
      </form>
    </Overlay>
  )
}
export function Library({
  projects,
  prefs,
  save,
  select,
  run,
  actor,
  close,
}: {
  projects: Project[]
  prefs: Prefs
  save: (p: Prefs) => Promise<boolean>
  select: (p: Project) => void
} & Base) {
  const [items, I] = useState<Trash>(),
    [target, T] = useState<Row>(),
    [error, E] = useState('')
  const reload = () => {
    void call<Trash>('list_trash')
      .then(I)
      .catch((e) => E(e.message))
  }
  useEffect(reload, [])
  const archived = projects.filter((p) => p.archived)
  const hidden = projects.filter((p) => !p.archived && prefs.hidden?.includes(p.id))
  const restore = async (x: Row) => {
    const proj = 'key' in x
    const r = await run(
      proj ? 'restore_project' : 'restore_task',
      { [proj ? 'projectId' : 'taskId']: x.id, version: x.version, actor },
      'Restaurado',
    )
    if (r) {
      reload()
      if (proj) select(r as Project)
    }
  }
  return (
    <Overlay title="Projetos ocultos e lixeira" kind="admin" close={close}>
      <div className="form">
        <h3>Arquivados para a equipe</h3>
        {!archived.length && <small>Nenhum projeto arquivado.</small>}
        {archived.map((p) => (
          <div className="row entry" key={p.id}>
            <Archive />
            {p.name}
            <button
              className="btn end"
              onClick={async () => {
                const restored = await run<Project>(
                  'update_project',
                  { projectId: p.id, version: p.version, actor, archived: false },
                  'Projeto desarquivado',
                )
                if (
                  restored &&
                  (!prefs.hidden?.includes(p.id) ||
                    (await save({ hidden: prefs.hidden.filter((id) => id !== p.id) })))
                )
                  select(restored)
              }}
            >
              Desarquivar
            </button>
          </div>
        ))}
        <h3>Ocultos neste Mac</h3>
        {!hidden.length && <small>Nenhum projeto oculto.</small>}
        {hidden.map((p) => (
          <div className="row" key={p.id}>
            <ProjectIcon p={p} />
            {p.name}
            <button
              className="btn end"
              onClick={async () => {
                if (await save({ hidden: prefs.hidden?.filter((id) => id !== p.id) })) select(p)
              }}
            >
              Mostrar e abrir
            </button>
          </div>
        ))}
        <h3>Lixeira</h3>
        <p>
          Itens ficam aqui até alguém restaurar ou excluir definitivamente. Projetos incluem todas as suas
          tarefas.
        </p>
        {error && <p className="warning">{error}</p>}
        {items ? (
          [...items.projects, ...items.tasks].map((x) => (
            <div className="row entry" key={x.id}>
              {'key' in x ? <ProjectIcon p={x} /> : <Inbox size={17} />}
              <div>
                <strong>{'key' in x ? x.name : x.title}</strong>
                <small>
                  {'key' in x ? 'Projeto' : projects.find((p) => p.id === x.projectId)?.name} ·{' '}
                  {x.deletedAt && time(x.deletedAt)}
                </small>
              </div>
              <button className="btn end" onClick={() => restore(x)}>
                Restaurar
              </button>
              <button className="icon danger" title="Excluir definitivamente" onClick={() => T(x)}>
                <Trash2 />
              </button>
            </div>
          ))
        ) : (
          <small>Carregando…</small>
        )}
        {items && !items.projects.length && !items.tasks.length && <small>Lixeira vazia.</small>}
        {target && (
          <Confirm
            target={target}
            run={run}
            actor={actor}
            permanent
            close={() => T(undefined)}
            after={reload}
          />
        )}
      </div>
    </Overlay>
  )
}
export const duration = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
export function Time({ t }: { t: Task }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!t.timerStartedAt) return
    tick(Date.now())
    const id = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [t.timerStartedAt])
  return (
    <code>
      {duration(
        t.elapsedSeconds + (t.timerStartedAt ? Math.max(0, (now - Date.parse(t.timerStartedAt)) / 1000) : 0),
      )}
    </code>
  )
}
export function TaskActions({
  t,
  p,
  close,
  run,
  actor,
  remove,
}: { t: Task; p: Project; remove: () => void } & Base) {
  const ref = { taskId: t.id, actor, version: t.version }
  const locked = t.locked || p.locked
  return (
    <>
      {!locked && t.status !== 'done' && (
        <button
          className="option"
          onClick={() => {
            void run(t.timerStartedAt ? 'stop_timer' : 'start_timer', ref)
            close()
          }}
        >
          {t.timerStartedAt ? <Pause /> : <Play />}
          {t.timerStartedAt ? 'Pausar' : 'Iniciar'} timer
        </button>
      )}
      {!locked && (
        <button
          className="option"
          onClick={() => {
            void run('update_task', { ...ref, assignee: t.assignee === actor ? null : actor })
            close()
          }}
        >
          <UsersRound />
          {t.assignee === actor ? 'Remover atribuição' : 'Atribuir a mim'}
        </button>
      )}
      <button
        className="option"
        disabled={p.locked}
        onClick={() => {
          void run(
            'create_task',
            {
              actor,
              projectId: p.id,
              title: ('Cópia · ' + t.title).slice(0, 512),
              description: t.description,
              priority: t.priority,
              labels: t.labels,
              color: t.color,
              steps: t.steps.map((s) => ({ ...s, done: false })),
            },
            'Cópia criada em A fazer',
          )
          close()
        }}
      >
        <CopyGlyph />
        Duplicar tarefa
      </button>
      <button
        className="option"
        disabled={p.locked}
        onClick={() => {
          void run('update_task', { ...ref, locked: !t.locked })
          close()
        }}
      >
        <LockKeyhole />
        {t.locked ? 'Desbloquear' : 'Bloquear'} tarefa
      </button>
      <hr />
      <button
        className="option danger"
        disabled={locked}
        onClick={() => {
          close()
          remove()
        }}
      >
        <Trash2 />
        Excluir tarefa
      </button>
    </>
  )
}
export function TaskTools({ t, p, run, actor, close }: { t: Task; p: Project } & Base) {
  const [trash, T] = useState(false)
  const { tasks, sessions, desktopId, recipients } = useWorkspace()
  const other = t.interventionMemberId && desktopId !== t.interventionMemberId
  const recipient = recipients.find((r) => r.id === t.interventionMemberId)
  const last = sessions.find((s) => s.taskId === t.id && s.active)?.agent || t.lastAgent
  const ref = { taskId: t.id, actor, version: t.version }
  const locked = t.locked || p.locked
  return (
    <div className="task-tools">
      <div className="row">
        <button
          className="btn"
          disabled={locked || t.status === 'done'}
          title={t.timerStartedAt ? 'Pausar timer' : 'Iniciar timer'}
          onClick={() => run(t.timerStartedAt ? 'stop_timer' : 'start_timer', ref)}
        >
          {t.timerStartedAt ? <Pause /> : <Timer />}
          <Time t={t} />
        </button>
        {last && (
          <span className="row">
            <Logo name={last} size={18} />
            Último agente · {last}
          </span>
        )}
        <div className="spacer" />
        <button
          disabled={p.locked}
          className={'icon ' + (t.locked ? 'attention' : '')}
          title={t.locked ? 'Desbloquear tarefa' : 'Bloquear edições e impedir que agentes assumam a tarefa'}
          onClick={() => run('update_task', { ...ref, locked: !t.locked })}
        >
          <LockKeyhole />
        </button>
        <button
          disabled={locked}
          className="icon danger"
          title="Mover tarefa para a lixeira"
          onClick={() => T(true)}
        >
          <Trash2 />
        </button>
      </div>
      {t.intervention && (
        <div className="request">
          <strong>
            {other
              ? 'Para ' +
                (recipient?.name || 'perfil indisponível') +
                ' · ' +
                t.interventionMemberId?.slice(0, 8)
              : t.interventionMemberId
                ? 'Precisa de você'
                : 'Pedido geral'}
          </strong>
          <p>{t.intervention}</p>
          <button
            className="btn"
            disabled={locked}
            onClick={() =>
              run(
                'update_task',
                { ...ref, intervention: null },
                other ? 'Pedido cancelado' : 'Solicitação resolvida',
              )
            }
          >
            <Check />
            {other ? 'Cancelar pedido' : 'Marcar como resolvida'}
          </button>
        </div>
      )}
      {t.dependsOn.map((id) => {
        const dep = tasks.find((v) => v.id === id)
        return (
          <small key={id}>
            {dep?.status === 'done' ? 'Dependência concluída' : 'Aguardando'} · {dep?.title || 'Indisponível'}
          </small>
        )
      })}
      {trash && <Confirm target={t} close={() => T(false)} after={close} run={run} actor={actor} />}
    </div>
  )
}
export type ProjectTab = 'columns' | 'badges' | 'policy' | 'members' | 'audit'
const tabs = [
  ['columns', 'Etapas', Columns3],
  ['badges', 'Badges', Tag],
  ['policy', 'Agentes', LockKeyhole],
  ['members', 'Acessos', UsersRound],
  ['audit', 'Auditoria', Activity],
] as const
export function Admin({
  p,
  initial,
  run,
  actor,
  close,
  init,
}: { p: Project; initial: ProjectTab; init: Init } & Base) {
  const [tab, setTab] = useState(initial),
    [pauseOnReview, setPause] = useState(!!p.pauseOnReview),
    [columns, C] = useState(p.columns),
    [badges, B] = useState(p.labelColors),
    [allowedAgents, A] = useState(p.allowedAgents),
    [allowedProviders, P] = useState(p.allowedProviders)
  const [version] = useState(p.version)
  const [name, N] = useState(''),
    [phase, H] = useState<Stage>('doing'),
    [color, G] = useState(palette[0]),
    [busy, W] = useState(false)
  const { agents, tasks } = useWorkspace()
  const toggle = (list: string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
  function patch(i: number, change: Partial<Column>) {
    C(columns.map((c, j) => (i === j ? { ...c, ...change } : c)))
  }
  function move(i: number, j: number) {
    const arr = [...columns]
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
    C(arr)
  }
  const save = async () => {
    W(true)
    const r = await run<Project>(
      'update_project',
      {
        projectId: p.id,
        version,
        actor,
        ...(pauseOnReview !== !!p.pauseOnReview ? { pauseOnReview } : {}),
        ...(JSON.stringify(p.columns) !== JSON.stringify(columns) ? { columns } : {}),
        ...(JSON.stringify(p.labelColors) !== JSON.stringify(badges) ? { labelColors: badges } : {}),
        ...(JSON.stringify([p.allowedProviders, p.allowedAgents]) !==
        JSON.stringify([allowedProviders, allowedAgents])
          ? { allowedProviders, allowedAgents }
          : {}),
      },
      'Configuração atualizada',
    )
    W(false)
    if (r) close()
  }
  return (
    <Overlay title={'Gerenciar · ' + p.name} kind="admin" close={close} locked={busy}>
      <div className="tabs setting-tabs">
        {tabs.map(([id, label, Icon]) => (
          <button
            key={id}
            className={tab === id ? 'active' : ''}
            onClick={() => {
              setTab(id)
              N('')
            }}
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
      {tab === 'members' || tab === 'audit' ? (
        <Members p={p} init={init} audit={tab === 'audit'} />
      ) : (
        <div className="form">
          {tab === 'columns' && (
            <>
              <p>
                A fase controla a fila dos agentes e as métricas. Ao remover uma etapa, suas tarefas voltam à
                coluna padrão da mesma fase.
              </p>
              <div className="row toggle-row">
                <div>
                  <strong>Pausar cronômetro em revisão</strong>
                  <small>Ao entrar em revisão, guarda o tempo acumulado. A retomada é manual.</small>
                </div>
                <button
                  className="toggle"
                  role="switch"
                  aria-label="Pausar cronômetro em revisão"
                  aria-checked={pauseOnReview}
                  onClick={() => setPause(!pauseOnReview)}
                >
                  <i />
                </button>
              </div>
              {columns.map((c, i) => (
                <div className="row lane-edit" key={c.id}>
                  <button
                    className="swatch"
                    title="Alternar cor da etapa"
                    style={{ background: c.color }}
                    onClick={() =>
                      patch(i, { color: palette[(palette.indexOf(c.color) + 1) % palette.length] })
                    }
                  />
                  <input
                    aria-label={'Nome da etapa ' + (i + 1)}
                    value={c.name}
                    maxLength={80}
                    onChange={(e) => patch(i, { name: e.target.value })}
                  />
                  <small>{stageNames[c.status]}</small>
                  <button
                    className="icon"
                    title="Mover à esquerda"
                    disabled={!i}
                    onClick={() => move(i, i - 1)}
                  >
                    <ArrowLeft />
                  </button>
                  <button
                    className="icon"
                    title="Mover à direita"
                    disabled={i === columns.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowRight />
                  </button>
                  <button
                    className="icon"
                    title={c.id === c.status ? 'Mantenha uma etapa base por fase' : 'Remover etapa'}
                    disabled={c.id === c.status}
                    onClick={() => C(columns.filter((v) => v.id !== c.id))}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
              {columns.length < 24 && (
                <div className="row add-lane">
                  <input
                    aria-label="Nova etapa do quadro"
                    placeholder="Nome da nova etapa"
                    value={name}
                    maxLength={80}
                    onChange={(e) => N(e.target.value)}
                  />
                  <Select
                    label="Fase da etapa"
                    value={phase}
                    onChange={(x) => H(x as Stage)}
                    items={stages.map((value) => ({ label: stageNames[value], value }))}
                  />
                  <button
                    className="btn"
                    disabled={!name.trim()}
                    onClick={() => {
                      const a = [...columns]
                      a.splice(a.map((c) => c.status).lastIndexOf(phase) + 1, 0, {
                        name: name.trim(),
                        color,
                        status: phase,
                        id: crypto.randomUUID(),
                      })
                      C(a)
                      N('')
                    }}
                  >
                    <Plus />
                    Adicionar
                  </button>
                </div>
              )}
              <Colors value={color} change={G} />
            </>
          )}
          {tab === 'badges' && (
            <>
              <p>
                Defina cores para as etiquetas do projeto. Agentes podem usar os mesmos nomes em{' '}
                <code>labels</code> pelo MCP.
              </p>
              {[...new Set([...Object.keys(badges), ...tasks.flatMap((t) => t.labels)])].map((key) => (
                <div className="row" key={key}>
                  <strong>{key}</strong>
                  <div className="spacer" />
                  <Colors value={badges[key] || ''} change={(v) => B({ ...badges, [key]: v })} />
                  <button
                    className="icon"
                    title="Restaurar cor automática"
                    onClick={() => {
                      const b = { ...badges }
                      delete b[key]
                      B(b)
                    }}
                  >
                    <X />
                  </button>
                </div>
              ))}
              <div className="row">
                <input
                  placeholder="Nome do badge"
                  value={name}
                  maxLength={64}
                  onChange={(e) => N(e.target.value)}
                />
                <button
                  className="btn"
                  disabled={!name.trim() || name.includes(',')}
                  onClick={() => {
                    B({ ...badges, [name.trim()]: color })
                    N('')
                  }}
                >
                  <Plus />
                  Adicionar badge
                </button>
              </div>
              <Colors value={color} change={G} />
            </>
          )}
          {tab === 'policy' && (
            <>
              <p>
                Lista vazia libera todos naquela categoria. Com as duas listas preenchidas, o agente precisa
                atender aos dois critérios. Alterar a política pausa execuções e timers.
              </p>
              <AdminPermission projectId={p.id} />
              <h3>Provedores permitidos</h3>
              <div className="provider-grid">
                {providers.map((v) => (
                  <button
                    key={v}
                    aria-pressed={allowedProviders.includes(v)}
                    onClick={() => P(toggle(allowedProviders, v))}
                  >
                    <Logo name={v} provider={v} />
                    {v}
                  </button>
                ))}
              </div>
              <h3>Agentes permitidos</h3>
              <div className="provider-grid">
                {agents.map((a) => (
                  <button
                    key={a.id}
                    aria-pressed={allowedAgents.includes(a.name)}
                    onClick={() => A(toggle(allowedAgents, a.name))}
                  >
                    <Logo name={a.name} />
                    {a.name}
                  </button>
                ))}
              </div>
              {!agents.length && <p>Cadastre o primeiro agente no menu lateral.</p>}
              <small>
                Credenciais individuais são obrigatórias para agentes remotos. O cliente local por stdio usa o
                nome informado pelo agente e o provedor do cliente.
              </small>
            </>
          )}
          {p.version !== version && <p className="warning">Projeto alterado. Reabra as configurações.</p>}
          <footer>
            <button className="btn" onClick={close}>
              Cancelar
            </button>
            <button
              className="btn primary"
              disabled={busy || p.locked || version !== p.version || columns.some((c) => !c.name.trim())}
              onClick={save}
            >
              Salvar alterações
            </button>
          </footer>
        </div>
      )}
    </Overlay>
  )
}
type Draft = { name: string; role: Access['role']; days: number }
function AdminPermission({ projectId }: { projectId: string }) {
  const [enabled, setEnabled] = useState<boolean>()
  const [error, setError] = useState('')
  const change = async (value?: boolean) => {
    setError('')
    setEnabled(undefined)
    try {
      setEnabled((await call<{ enabled: boolean }>('app_permissions', { projectId, enabled: value })).enabled)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    void change()
  }, [projectId])
  return (
    <div className="row toggle-row">
      <div>
        <strong>Administração via MCP</strong>
        <small>
          Permite aos clientes pessoais deste Mac alterar bloqueios e políticas, ler a auditoria, propor
          convites e revogar acessos neste projeto. A mudança é imediata.
        </small>
        {error && <p className="warning">{error}</p>}
      </div>
      <button
        className="toggle"
        role="switch"
        aria-label="Administração via MCP"
        aria-checked={!!enabled}
        disabled={enabled === undefined}
        onClick={() => change(!enabled)}
      >
        <i />
      </button>
    </div>
  )
}
type Audit = {
  id: string
  memberId: string
  name: string
  operation: string
  role: Access['role']
  createdAt: string
  outcome: string
  taskId: string | null
}
const roles = { viewer: 'Leitor', editor: 'Editor', agent: 'Agente MCP' }
export function Copy({ value, label }: { value: string; label: string }) {
  const [text, D] = useState('')
  return (
    <button
      className="btn"
      type="button"
      onClick={async () => {
        try {
          if (!native('nexoCopy', value)) await navigator.clipboard.writeText(value)
          D('Copiado')
        } catch {
          D('Falha ao copiar')
        }
        setTimeout(() => D(''), 1800)
      }}
    >
      <CopyIcon />
      {text || label}
    </button>
  )
}
const CopyIcon = CopyGlyph
function Members({ p, init, audit }: { p: Project; init: Init; audit: boolean }) {
  const { agents, tasks } = useWorkspace()
  const [list, L] = useState<{ members: Access[]; audit: Audit[] }>(),
    [name, N] = useState(''),
    [role, R] = useState<Access['role']>('viewer'),
    [days, D] = useState('30'),
    [token, K] = useState(''),
    [err, E] = useState(''),
    [filter, F] = useState(''),
    [busy, W] = useState(false)
  const [remote, H] = useState('')
  const [draft, setDraft] = useState<Draft>()
  function clearDraft() {
    void call('app_permissions', { projectId: p.id, dismiss: true })
      .then(() => setDraft(undefined))
      .catch((e) => E(e.message))
  }
  const reload = () => {
    void call<{ members: Access[]; audit: Audit[] }>('members', { projectId: p.id })
      .then(L)
      .catch((e) => E(e.message))
  }
  useEffect(() => {
    reload()
    void call<{ invitation?: Draft }>('app_permissions', { projectId: p.id })
      .then((x) => setDraft(x.invitation))
      .catch((e) => E(e.message))
    void call<Health>('health')
      .then((x) => H(x.remote?.url || ''))
      .catch(() => {})
    const id = setInterval(() => !document.hidden && reload(), 12000)
    return () => clearInterval(id)
  }, [p.id])
  const url = remote || init.connections.active?.remoteUrl || init.mcpUrl || ''
  const address = role === 'agent' ? url : url.replace(/\/mcp$/, '/guest/')
  async function submit(id?: string) {
    E('')
    W(true)
    try {
      const result = await call<{ token?: string }>(id ? 'revoke' : 'invite', {
        projectId: p.id,
        ...(id ? { id } : { name, role, days: Number(days) }),
      })
      K(result.token || '')
      reload()
    } catch (e) {
      E((e as Error).message)
    } finally {
      W(false)
    }
  }
  const verbs: Record<string, string> = {
    invite: 'Convite criado',
    handoff_task: 'Transferiu tarefa',
    accept_handoff: 'Aceitou transferência',
    revoke: 'Acesso revogado',
    login: 'Entrou',
    resolve_request: 'Resolveu intervenção',
    update_task: 'Atualizou tarefa',
    create_task: 'Criou tarefa',
    add_note: 'Comentou',
    claim_next: 'Assumiu tarefa',
    release_session: 'Liberou sessão',
    start_timer: 'Iniciou timer',
    stop_timer: 'Pausou timer',
  }
  return (
    <div className="form">
      {audit ? (
        <>
          <p>
            Acessos e ações autenticadas de convidados e agentes remotos. Os 250 eventos mais recentes
            aparecem aqui.
          </p>
          <Select
            label="Filtrar por identidade"
            value={filter}
            items={[
              { label: 'Todas as identidades', value: '' },
              ...(list?.members || []).map((a) => ({
                value: a.id,
                label: a.name + ' · ' + a.id.slice(0, 6),
              })),
            ]}
            onChange={F}
          />
          {list?.audit
            .filter((a) => !filter || a.memberId === filter)
            .map((a) => (
              <div className="entry row" key={a.id}>
                <div>
                  <strong>
                    {a.name} · {a.memberId.slice(0, 6)}
                  </strong>
                  <small>
                    {roles[a.role]} · {verbs[a.operation] || a.operation}{' '}
                    {tasks.find((t) => t.id === a.taskId)?.title}{' '}
                    {a.outcome === 'error' ? '· Falhou' : a.outcome === 'pending' ? '· Em curso' : ''}
                  </small>
                </div>
                <small className="end">{time(a.createdAt)}</small>
              </div>
            ))}
          {!list?.audit.length && <p>Nenhuma ação externa registrada.</p>}
        </>
      ) : (
        <>
          {token ? (
            <>
              <h3>Credencial de {name}</h3>
              <p>
                Copie a chave agora. Ela não ficará visível de novo. Envie por um canal privado separado do
                endereço.
              </p>
              <code className="access-key">{address}</code>
              {address.includes('127.0.0.1') && (
                <small>
                  Endereço privado. Outro computador precisa de um túnel SSH para esta porta ou do endereço
                  HTTPS da VPS.
                </small>
              )}
              <div className="row">
                <Copy value={address} label="Copiar endereço" />
                <Copy value={token} label="Copiar chave" />
                <button
                  className="btn end"
                  onClick={() => {
                    K('')
                    N('')
                  }}
                >
                  Concluir
                </button>
              </div>
            </>
          ) : (
            <>
              {draft && (
                <div className="entry row">
                  <div>
                    <strong>Convite sugerido pelo MCP</strong>
                    <small>
                      {draft.name} · {roles[draft.role]} · {draft.days} dias
                    </small>
                  </div>
                  <button
                    className="btn end"
                    onClick={() => {
                      N(draft.name)
                      R(draft.role)
                      D(String(draft.days))
                      clearDraft()
                    }}
                  >
                    Preencher
                  </button>
                  <button className="icon" title="Descartar proposta" onClick={clearDraft}>
                    <X />
                  </button>
                </div>
              )}
              <p>
                O leitor visualiza o quadro. O editor também cria, renomeia, move, conclui etapas e comenta.
                Agentes recebem uma chave MCP vinculada ao nome cadastrado.
              </p>
              <div className="grid">
                <div className="field">
                  Permissão
                  <Select
                    label="Permissão"
                    value={role}
                    onChange={(r) => {
                      R(r as Access['role'])
                      N('')
                    }}
                    items={Object.entries(roles).map(([value, label]) => ({ value, label }))}
                  />
                </div>
                <div className="field">
                  Expira em
                  <Select
                    label="Expira em"
                    value={days}
                    onChange={D}
                    items={[...new Set(['1', '7', '30', '90', '365', days])].map((value) => ({
                      label: value + (value === '1' ? ' dia' : ' dias'),
                      value,
                    }))}
                  />
                </div>
              </div>
              {role === 'agent' ? (
                <Select
                  label="Nome do agente"
                  value={name}
                  items={agents.map((a) => ({ value: a.name, label: a.name, icon: <Logo name={a.name} /> }))}
                  onChange={N}
                  placeholder={agents.length ? 'Escolha um agente' : 'Cadastre um agente no menu lateral'}
                />
              ) : (
                <label>
                  Nome da pessoa
                  <input
                    required
                    value={name}
                    maxLength={90}
                    placeholder="Como aparece na auditoria"
                    onChange={(e) => N(e.target.value)}
                  />
                </label>
              )}
              <button
                className="btn primary"
                disabled={busy || !name.trim() || !address}
                onClick={() => submit()}
              >
                Gerar convite privado
              </button>
            </>
          )}
          <h3>Identidades deste projeto</h3>
          {list?.members.map((a) => (
            <div className="entry row" key={a.id}>
              <div>
                <strong>
                  {a.name} · {a.id.slice(0, 6)}
                </strong>
                <small>
                  {roles[a.role]} ·{' '}
                  {a.revokedAt
                    ? 'Revogado'
                    : Date.parse(a.expiresAt) < Date.now()
                      ? 'Expirado'
                      : 'Expira em ' + time(a.expiresAt)}
                </small>
              </div>
              {!a.revokedAt && Date.parse(a.expiresAt) > Date.now() && (
                <button className="btn end danger" disabled={busy} onClick={() => submit(a.id)}>
                  Revogar
                </button>
              )}
            </div>
          ))}
        </>
      )}
      {err && <p className="warning">{err}</p>}
    </div>
  )
}
export function MonitorPanel({
  init,
  close,
  sound,
  save,
}: {
  init: Init
  close: () => void
  sound: boolean
  save: (p: Prefs) => Promise<boolean>
}) {
  const [health, H] = useState<Health>(),
    [err, E] = useState('')
  function load() {
    void call<Health>('health')
      .then((h) => {
        H(h)
        E('')
      })
      .catch((e) => E(e.message))
  }
  useEffect(() => {
    load()
    const id = setInterval(() => !document.hidden && load(), 15000)
    return () => clearInterval(id)
  }, [])
  const service = (name: string, on: boolean, age: number | null, ms?: number | null) => (
    <div className="entry row">
      <i className={on ? 'running' : 'stopped'} />
      <div>
        <strong>{name}</strong>
        <small>
          {on ? 'Online' : 'Offline'}
          {ms != null ? ' · ' + ms + ' ms' : ''}
        </small>
      </div>
      <code className="end">{age !== null ? duration(age) : '—'}</code>
    </div>
  )
  return (
    <Overlay title="Sistema e notificações" close={close}>
      <div className="form">
        <div className="row">
          <strong>Serviços</strong>
          <small className="end">Tempo ativo · h:mm:ss</small>
          <button className="icon" title="Atualizar diagnóstico" onClick={load}>
            <RefreshCw />
          </button>
        </div>
        {health && (
          <>
            {service('Nexo · Mac', true, health.uptimeSeconds)}
            {service('Servidor MCP local', health.localMcp, health.localMcp ? health.uptimeSeconds : null)}
            {service(
              'PostgreSQL ' + (health.postgres.version?.split(' ')[0] || ''),
              health.postgres.online,
              health.postgres.uptimeSeconds,
              health.postgres.latencyMs,
            )}
            {health.remote ? (
              <>
                {service('Servidor MCP remoto', health.remote.online, health.remote.uptimeSeconds)}
                {service(
                  'Redis',
                  health.remote.redis.online,
                  health.remote.redis.uptimeSeconds,
                  health.remote.redis.latencyMs,
                )}
                <small>Último sinal remoto · {time(health.remote.checkedAt)}</small>
                <Copy label="Copiar endereço MCP remoto" value={health.remote.url} />
              </>
            ) : (
              <small>
                {init.connections.active?.remoteUrl
                  ? 'Aguardando o primeiro sinal do servidor remoto.'
                  : 'Sem monitor remoto neste banco. Redis é opcional no modo local.'}
              </small>
            )}
            <div className="entry row">
              <i className={health.backup?.lastAttemptOk ? 'running' : 'stopped'} />
              <div>
                <strong>Backup da VPS</strong>
                {health.backup?.validAt ? (
                  <small>
                    Restauração verificada · {time(health.backup.validAt)} ·{' '}
                    {((health.backup.bytes || 0) / 1024).toLocaleString('pt-BR', {
                      maximumFractionDigits: 1,
                    })}{' '}
                    KiB criptografados
                  </small>
                ) : (
                  <small>Sem cópia verificada neste banco.</small>
                )}
                {health.backup && !health.backup.lastAttemptOk && (
                  <small className="warning">Última tentativa falhou · {time(health.backup.checkedAt)}</small>
                )}
              </div>
            </div>
            <small>Consulta automática a cada 15 segundos · {time(health.checkedAt)}</small>
          </>
        )}
        {err && <p className="warning">{err}</p>}
        <div className="row toggle-row">
          <div>
            <strong>Alertas sonoros</strong>
            <small>
              Criação, mudança de etapa, atribuições a você e pedidos de intervenção em todos os projetos
              ativos.
            </small>
          </div>
          <button
            className="toggle"
            role="switch"
            aria-label="Alertas sonoros"
            aria-checked={sound}
            onClick={() => save({ sound: !sound })}
          >
            <i />
          </button>
        </div>
      </div>
    </Overlay>
  )
}
