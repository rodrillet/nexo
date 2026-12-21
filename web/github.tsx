import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  CircleDot,
  CircleSlash,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  GitMerge,
  Link2,
  MessageSquare,
  RefreshCw,
  TriangleAlert,
  Clock3,
  Tags,
  ChevronDown,
  ExternalLink,
  Milestone,
  CircleX,
} from './icons'
import type { Check, Overview, PullDetails, Warning } from '../server/github-monitor'
import type { GitEvent } from '../server/github-events'
import type { Project, Task } from '../server/types'
import { call, date, github, time, titleKey, type Run } from './ui'
import { useWorkspace } from './controls'
import './github.css'
import { trace } from './trace'

const traceKinds = { issue: 'Issue', pr: 'PR', commit: 'Commit', comment: 'Comentário' } as const

const labels: Record<string, string> = {
  open: 'Aberto',
  closed: 'Fechado',
  merged: 'Integrado',
  draft: 'Rascunho',
  failure: 'Falhou',
  error: 'Erro',
  success: 'Passou',
  neutral: 'Neutro',
  pending: 'Pendente',
  cancelled: 'Cancelado',
  skipped: 'Ignorado',
  action_required: 'Requer ação',
  queued: 'Na fila',
  waiting: 'Aguardando',
  in_progress: 'Executando',
  timed_out: 'Tempo esgotado',
  stale: 'Expirado',
  APPROVED: 'Aprovado',
  CHANGES_REQUESTED: 'Mudanças solicitadas',
  COMMENTED: 'Comentou',
  DISMISSED: 'Revisão dispensada',
}
const status = (state: string) => (Object.hasOwn(labels, state) ? labels[state] : state)
function stateColor(state: string) {
  if (
    ['failure', 'error', 'startup_failure', 'timed_out', 'CHANGES_REQUESTED', 'action_required'].includes(
      state,
    )
  )
    return 'red'
  if (['success', 'APPROVED', 'open'].includes(state)) return 'green'
  if (['pending', 'queued', 'waiting', 'in_progress', 'requested'].includes(state)) return 'yellow'
  if (state === 'merged') return 'accent'
  return 'muted'
}
function State({ state }: { state: string }) {
  const color = stateColor(state)
  const Icon =
    color === 'red'
      ? CircleX
      : color === 'green'
        ? CheckCircle2
        : color === 'yellow'
          ? Clock3
          : color === 'accent'
            ? GitMerge
            : CircleSlash
  return (
    <span className="gh-state" style={{ color: 'var(--' + color + ')' }}>
      <Icon size={14} />
      {status(state)}
    </span>
  )
}
function Warnings({ warnings }: { warnings: Warning[] }) {
  if (!warnings.length) return null
  return (
    <details className="gh-limits">
      <summary>
        <TriangleAlert size={14} />
        Dados parciais · {warnings.map((w) => w.area).join(', ')}
      </summary>
      {warnings.map((w) => (
        <p key={w.area}>
          <b>{w.area}</b> · {w.message}
        </p>
      ))}
    </details>
  )
}
function Checks({ checks }: { checks: Check[] }) {
  if (!checks.length) return <small>Sem verificações disponíveis para este commit.</small>
  return (
    <div className="gh-checks">
      {checks.map((c, i) => (
        <div className="row" key={i}>
          <span className="gh-name" title={c.name}>
            {c.name}
          </span>
          <small>{c.source === 'status' ? 'Status' : 'Check'}</small>
          <State state={c.state} />
        </div>
      ))}
    </div>
  )
}
function useRead<T>(projectId: string, number?: number) {
  const [revision, refresh] = useState(0)
  const [result, finish] = useState<{ data?: T; error?: string }>({})
  useEffect(() => {
    let active = true
    finish({})
    call<T>(number ? 'github_reviews' : 'github_overview', { projectId, number, refresh: revision > 0 })
      .then((data) => {
        if (active) finish({ data })
      })
      .catch((e) => {
        if (active) finish({ error: e.message })
      })
    return () => {
      active = false
    }
  }, [projectId, number, revision])
  return { ...result, reload: () => refresh((n) => n + 1) }
}
function Review({ projectId, number }: { projectId: string; number: number }) {
  const { data: d, error, reload } = useRead<PullDetails>(projectId, number)
  if (error)
    return (
      <div className="row" role="alert">
        {error}
        <button className="btn" onClick={reload}>
          Tentar novamente
        </button>
      </div>
    )
  if (!d) return <small role="status">Consultando revisões e verificações…</small>
  return (
    <div className="gh-review">
      <div className="row">
        <GitBranch size={14} />
        <code>{d.head}</code> em <code>{d.base}</code>
        <button
          className="icon tiny end"
          title="Atualizar revisões"
          aria-label="Atualizar revisões"
          onClick={reload}
        >
          <RefreshCw />
        </button>
      </div>
      <div className="row">
        <small>
          {d.commits} {d.commits === 1 ? 'commit' : 'commits'} · {d.files}{' '}
          {d.files === 1 ? 'arquivo' : 'arquivos'}
        </small>
        <b style={{ color: 'var(--green)' }}>+{d.additions}</b>
        <b style={{ color: 'var(--red)' }}>−{d.deletions}</b>
      </div>
      {d.mergeable === false && d.state === 'open' && (
        <span className="gh-alert">O GitHub detectou conflitos de integração.</span>
      )}
      {d.requested.length > 0 && <small>Revisão solicitada a {d.requested.join(', ')}</small>}
      {d.reviews.map((r) => (
        <a className="gh-entry" key={r.name} target="_blank" rel="noreferrer" href={r.url}>
          <b>@{r.name}</b>
          <small>{r.current ? date(r.at) : 'Commit anterior'}</small>
          <State state={r.decision} />
        </a>
      ))}
      {!d.reviews.length && !d.requested.length && <small>Sem decisões de revisão disponíveis.</small>}
      <h4>
        Verificações · <code>{d.sha.slice(0, 7)}</code>
      </h4>
      <Checks checks={d.checks} />
      <Warnings warnings={d.warnings} />
    </div>
  )
}
function ReviewToggle({ projectId, number }: { projectId: string; number: number }) {
  const [expanded, show] = useState(false)
  return (
    <>
      <button className="gh-expand" aria-expanded={expanded} onClick={() => show(!expanded)}>
        <ChevronDown size={14} />
        Revisões e verificações
      </button>
      {expanded && <Review projectId={projectId} number={number} />}
    </>
  )
}
const kinds = { pr: 'Pull requests', commit: 'Commits', issue: 'Issues', comment: 'Comentários' }
function Linked({ event, projectId }: { event: GitEvent; projectId: string }) {
  const Icon = { pr: GitPullRequest, commit: GitCommitHorizontal, issue: CircleDot, comment: MessageSquare }[
    event.kind
  ]
  const info = event.metadata
  return (
    <div className="gh-link">
      <a className="git-event" href={event.url} target="_blank" rel="noreferrer">
        <Icon size={16} />
        <span>
          <b>{event.ref}</b> {event.title}
          <small>
            {event.author} · {time(event.createdAt)}
          </small>
        </span>
        <ArrowUpRight size={15} />
      </a>
      {event.state && (
        <div className="gh-meta">
          <State state={info?.draft && event.state === 'open' ? 'draft' : event.state} />
          {info?.branch && <code title={info.branch}>{info.branch}</code>}
          {info?.milestone && (
            <span>
              <Milestone size={13} /> {info.milestone}
            </span>
          )}
          {info?.labels.map((l) => (
            <span key={l}>
              <Tags size={13} /> {l}
            </span>
          ))}
        </div>
      )}
      {info?.requested.length ? <small>Revisão solicitada a {info.requested.join(', ')}</small> : null}
      {(event.history?.length ?? 0) > 1 && (
        <div className="gh-changes">
          {event.history!.map((entry, i) => (
            <span key={i}>
              {status(entry.state)} · {time(entry.at)}
            </span>
          ))}
        </div>
      )}
      {event.kind === 'pr' && <ReviewToggle projectId={projectId} number={Number(event.ref.slice(1))} />}
    </div>
  )
}
export function GitLinks({ t, p, run }: { t: Task; p: Project; run: Run }) {
  const [url, setUrl] = useState(''),
    [busy, setBusy] = useState(false),
    [filter, choose] = useState('')
  const { git, sessions } = useWorkspace()
  const links = git.filter((e) => e.taskId === t.id)
  const steps = trace(
    links,
    sessions.filter((s) => s.taskId === t.id),
  )
  if (!p.repo)
    return (
      <div className="tab-empty">
        <p>Sem repositório vinculado. Com ele, commits, issues e PRs que citam a tarefa aparecem aqui.</p>
        <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent('nexo-github'))}>
          {github()} Vincular repositório
        </button>
      </div>
    )
  const locked = p.locked || t.locked
  return (
    <section className="runs gh-tracker">
      <p>
        Inclua <code>{titleKey(p, t)}</code> na mensagem de commit, no nome da branch ou no texto de uma issue
        ou PR de {p.repo}.
      </p>
      {!locked && (
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            try {
              if (await run('github_link', { taskId: t.id, url: url.trim() }, 'Vínculo adicionado')) {
                setUrl('')
                choose('')
              }
            } finally {
              setBusy(false)
            }
          }}
        >
          <input
            type="url"
            aria-label="Link do GitHub"
            required
            placeholder="https://github.com/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn" disabled={!url || busy}>
            <Link2 />
            Vincular
          </button>
        </form>
      )}
      <div className="row">
        {t.githubIssue && (
          <a
            target="_blank"
            rel="noreferrer"
            href={'https://github.com/' + p.repo + '/issues/' + t.githubIssue}
          >
            {github()}Issue principal #{t.githubIssue}
            <ArrowUpRight size={14} />
          </a>
        )}
        {!locked && (
          <button
            className="btn end"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await run('github_sync', { projectId: p.id }, 'Eventos sincronizados')
              } finally {
                setBusy(false)
              }
            }}
          >
            <RefreshCw />
            {busy ? 'Buscando…' : 'Buscar eventos'}
          </button>
        )}
      </div>
      {steps.length > 0 && (
        <ol className="gh-trace" aria-label="Rastro no GitHub">
          {steps.map((s, i) => (
            <li key={i}>
              <time dateTime={s.at}>{time(s.at)}</time>
              <a href={s.url} target="_blank" rel="noreferrer" title={s.title}>
                {traceKinds[s.kind]} {s.kind === 'commit' ? s.ref.slice(0, 7) : s.ref}
              </a>
              {s.state ? <State state={s.state} /> : <span />}
              <small title={s.agent ? 'Execução aberta neste momento' : 'Autor no GitHub'}>
                {s.agent ? [s.agent, s.origin].filter(Boolean).join(' · ') : s.author ? '@' + s.author : ''}
              </small>
            </li>
          ))}
        </ol>
      )}
      {links.length > 3 && (
        <div className="gh-tabs">
          <button aria-pressed={!filter} onClick={() => choose('')}>
            Todos
          </button>
          {Object.entries(kinds)
            .filter(([k]) => links.some((e) => e.kind === k))
            .map(([k, label]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => choose(k)}>
                {label}
              </button>
            ))}
        </div>
      )}
      {links
        .filter((e) => !filter || e.kind === filter)
        .map((event) => (
          <Linked event={event} key={event.id} projectId={p.id} />
        ))}
      {!links.length && <small>Os eventos vinculados aparecerão aqui.</small>}
    </section>
  )
}

function Workflows({ runs }: { runs: Overview['workflows'] }) {
  const [failures, filter] = useState(false)
  const failed = runs.filter((r) => stateColor(r.state) === 'red')
  if (!runs.length) return <small>Nenhuma execução disponível.</small>
  return (
    <>
      <div className="row">
        <strong>Últimas execuções</strong>
        <small>{runs.length} no total</small>
        {!!failed.length && (
          <button className="end gh-expand" onClick={() => filter(!failures)}>
            {failures ? 'Ver todas' : 'Só falhas'}
          </button>
        )}
      </div>
      <div className="gh-workflows">
        {[...runs].reverse().map((r) => (
          <a
            key={r.id}
            href={r.url}
            target="_blank"
            rel="noreferrer"
            style={{ background: 'var(--' + stateColor(r.state) + ')' }}
            aria-label={r.title + ' · ' + status(r.state) + ' · ' + time(r.createdAt)}
            title={r.title + ' · ' + status(r.state) + ' · ' + time(r.createdAt)}
          />
        ))}
      </div>
      {(failures ? failed : runs).map((r) => (
        <a className="gh-entry" href={r.url} key={r.id} target="_blank" rel="noreferrer">
          <span className="gh-name">
            {r.title}
            <small>
              {r.branch} · {time(r.createdAt)} {r.seconds !== null && '· ' + r.seconds + ' s'}
            </small>
          </span>
          <code>{r.sha.slice(0, 7)}</code>
          <State state={r.state} />
          <ExternalLink size={13} />
        </a>
      ))}
    </>
  )
}
function Backlog({ projectId, items }: { projectId: string; items: Overview['backlog'] }) {
  const [query, set] = useState('')
  const visible = items.filter((i) =>
    [i.title, ...i.labels, '#' + i.number].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <input
        placeholder="Buscar por título, etiqueta ou número"
        aria-label="Buscar itens do repositório"
        value={query}
        onChange={(e) => set(e.target.value)}
      />
      {visible.map((i) => (
        <div key={i.number}>
          <a className="gh-entry" href={i.url} target="_blank" rel="noreferrer">
            {i.kind === 'pr' ? <GitPullRequest size={16} /> : <CircleDot size={16} />}
            <span className="gh-name">
              <b>#{i.number}</b> {i.title}
              <small>
                {i.draft ? 'Rascunho · ' : ''}
                {date(i.updatedAt)} {i.labels.length > 0 && '· ' + i.labels.join(', ')}
              </small>
            </span>
            <ExternalLink size={14} />
          </a>
          {i.kind === 'pr' && <ReviewToggle number={i.number} projectId={projectId} />}
        </div>
      ))}
      {!visible.length && <small>Nenhum item aberto encontrado.</small>}
    </>
  )
}
function Milestones({ data: d }: { data: Overview }) {
  return (
    <>
      <h3>Marcos em aberto</h3>
      {d.goals.map((g) => (
        <a href={g.url} className="gh-entry" key={g.url} target="_blank" rel="noreferrer">
          <Milestone size={16} />
          <span className="gh-name">
            {g.title}
            <small className={g.late ? 'gh-alert' : ''}>
              {g.due ? (g.late ? 'Vencido em ' : 'Prazo em ') + date(g.due, true) : 'Sem prazo'}
            </small>
          </span>
          <progress max={g.done + g.open || 1} value={g.done} aria-label={g.title} />
          <small>
            {g.done} de {g.done + g.open}
          </small>
        </a>
      ))}
      {!d.goals.length && <small>Nenhum marco aberto disponível.</small>}
      <h3>Versões publicadas</h3>
      {d.releases.map((r) => (
        <a className="gh-entry" href={r.url} target="_blank" rel="noreferrer" key={r.tag}>
          <Tags size={16} />
          <span className="gh-name">
            {r.title}
            <small>
              {r.tag}
              {r.prerelease && ' · Prévia'}
            </small>
          </span>
          <small>{date(r.publishedAt, true)}</small>
          <ExternalLink size={14} />
        </a>
      ))}
      {!d.releases.length && <small>Nenhuma versão publicada disponível.</small>}
    </>
  )
}
export function RepositoryMonitor({ projectId }: { projectId: string }) {
  const { data: d, error, reload } = useRead<Overview>(projectId)
  const [tab, select] = useState(0)
  if (error)
    return (
      <div className="row" role="alert">
        {error}
        <button className="btn" onClick={reload}>
          Tentar novamente
        </button>
      </div>
    )
  if (!d) return <small role="status">Consultando o repositório…</small>
  const failed = d.alerts.checks.length + d.alerts.workflows
  return (
    <section className="gh-monitor">
      <div className="gh-tabs">
        {['Branch padrão', 'Actions', 'Issues e PRs', 'Marcos e versões'].map((name, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => select(i)}>
            {name}
          </button>
        ))}
        <button
          className="icon end"
          aria-label="Atualizar dados do repositório"
          title="Atualizar dados do repositório"
          onClick={reload}
        >
          <RefreshCw />
        </button>
      </div>
      {(!!failed || d.alerts.overdue > 0 || d.archived) && (
        <div className="gh-alert row">
          <TriangleAlert size={16} />
          {[
            d.archived ? 'Repositório arquivado' : '',
            d.alerts.checks.length
              ? d.alerts.checks.length +
                (d.alerts.checks.length === 1 ? ' verificação falhou' : ' verificações falharam') +
                ' na branch padrão'
              : '',
            d.alerts.workflows
              ? d.alerts.workflows +
                (d.alerts.workflows === 1 ? ' execução com falha' : ' execuções com falha')
              : '',
            d.alerts.overdue
              ? d.alerts.overdue + (d.alerts.overdue === 1 ? ' marco em atraso' : ' marcos em atraso')
              : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      )}
      <Warnings warnings={d.warnings} />
      <div className="gh-content" key={tab}>
        {tab === 0 && (
          <>
            <div className="row">
              <GitBranch size={16} />
              <strong>{d.branch}</strong>
              {d.sha && (
                <a
                  href={'https://github.com/' + d.repo + '/commit/' + d.sha}
                  target="_blank"
                  rel="noreferrer"
                >
                  <code>{d.sha.slice(0, 7)}</code>
                  <ArrowUpRight size={14} />
                </a>
              )}
            </div>
            <Checks checks={d.checks} />
          </>
        )}
        {tab === 1 && <Workflows runs={d.workflows} />}
        {tab === 2 && <Backlog projectId={projectId} items={d.backlog} />}
        {tab === 3 && <Milestones data={d} />}
      </div>
    </section>
  )
}
