import { useEffect, useState } from 'react'
import { type Project, type Task, type Trash } from '../server/types'
import { call, Logo, Overlay, Pop, ProjectIcon, time, titleKey, type Run, type Prefs } from './ui'
import { useWorkspace } from './controls'
import {
  Archive,
  ArrowRight,
  Check,
  Ellipsis,
  Pencil,
  Copy as CopyGlyph,
  LockKeyhole,
  Pause,
  Play,
  Timer,
  Trash2,
  UsersRound,
  Inbox,
} from './icons'

export type Base = { run: Run; actor: string; close: () => void }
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
          const name = t.title.trim().slice(0, 80)
          const template = {
            name,
            title: '',
            description: t.description.slice(0, 20000),
            steps: t.steps.map((s) => s.title).slice(0, 50),
            labels: t.labels.slice(0, 20),
            priority: t.priority,
          }
          void run(
            'update_project',
            {
              projectId: p.id,
              version: p.version,
              templates: [...(p.templates ?? []).filter((x) => x.name !== name), template].slice(-30),
              actor,
            },
            'Modelo “' + name + '” salvo no projeto',
          )
          close()
        }}
      >
        <CopyGlyph />
        Salvar como modelo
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
export function TaskTools({ t, p, run, actor }: { t: Task; p: Project } & Base) {
  const { tasks, sessions, desktopId, recipients } = useWorkspace()
  const other = t.interventionMemberId && desktopId !== t.interventionMemberId
  const recipient = recipients.find((r) => r.id === t.interventionMemberId)
  const last = sessions.find((s) => s.taskId === t.id && s.active)?.agent || t.lastAgent
  const ref = { taskId: t.id, actor, version: t.version }
  const locked = t.locked || p.locked
  const deps = t.dependsOn.map((id) => ({ id, dep: tasks.find((v) => v.id === id) }))
  const open = deps.filter((d) => d.dep?.status !== 'done')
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
        {t.locked && (
          <span className="row locked-note">
            <LockKeyhole size={14} />
            Bloqueada
          </span>
        )}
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
      {open.length > 0 && (
        <div className="request dep-open" role="status">
          <strong>
            {open.length === 1 ? 'Aguardando 1 dependência' : 'Aguardando ' + open.length + ' dependências'}
          </strong>
          <p>Agentes só assumem esta tarefa depois que as dependências forem concluídas.</p>
          {open.map(({ id, dep }) =>
            dep ? (
              <button
                key={id}
                className="dep"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent('nexo-open', { detail: 'task/' + titleKey(p, dep) }))
                }
              >
                {titleKey(p, dep)} · {dep.title}
                <ArrowRight size={14} />
              </button>
            ) : (
              <small key={id}>Dependência indisponível</small>
            ),
          )}
        </div>
      )}
      {deps.length > open.length && (
        <small>
          {deps.length - open.length === 1
            ? '1 dependência concluída'
            : deps.length - open.length + ' dependências concluídas'}
        </small>
      )}
    </div>
  )
}
/** Ações menos usadas da tarefa, atrás de um menu no cabeçalho do detalhe. */
export function TaskMenu({
  t,
  p,
  run,
  actor,
  close,
  edit,
}: { t: Task; p: Project; edit: () => void } & Base) {
  const [trash, T] = useState(false)
  const locked = t.locked || p.locked
  return (
    <>
      <Pop button={<Ellipsis />} title="Mais ações" className="icon">
        <button className="option" role="menuitem" disabled={locked} onClick={edit}>
          <Pencil />
          Editar tudo
        </button>
        <button
          className="option"
          role="menuitem"
          disabled={p.locked}
          onClick={() => run('update_task', { taskId: t.id, actor, version: t.version, locked: !t.locked })}
        >
          <LockKeyhole />
          {t.locked ? 'Desbloquear tarefa' : 'Bloquear tarefa'}
        </button>
        <button className="option danger" role="menuitem" disabled={locked} onClick={() => T(true)}>
          <Trash2 />
          Mover para a lixeira
        </button>
      </Pop>
      {trash && <Confirm target={t} close={() => T(false)} after={close} run={run} actor={actor} />}
    </>
  )
}
