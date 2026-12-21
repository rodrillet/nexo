import { useState } from 'react'
import type { Project, Task, Activity } from '../server/types'
import { useWorkspace, Select } from './controls'
import { Copy } from './admin'
import { Logo, Overlay, date, titleKey, type Run } from './ui'
import {
  ArrowRightLeft,
  ArrowRight,
  History,
  CheckCheck,
  Undo,
  Play,
  Pause,
  Plus,
  UsersRound,
  Pencil,
  Timer,
  MessageSquare,
  Check,
  Radio,
  type NexoIcon,
} from './icons'
import './transfers.css'

const eventsMap: Record<string, [NexoIcon, string, string]> = {
  handoff: [ArrowRightLeft, 'Transferiu', 'accent'],
  accept: [CheckCheck, 'Aceitou', 'green'],
  return: [Undo, 'Devolveu', 'yellow'],
  claim: [Play, 'Assumiu', 'blue'],
  resume: [Radio, 'Retomou', 'teal'],
  release: [Pause, 'Liberou a sessão', 'muted'],
  create: [Plus, 'Criou a tarefa', 'blue'],
  update: [Pencil, 'Atualizou', 'muted'],
  assign: [UsersRound, 'Alterou o responsável', 'accent'],
  timer: [Timer, 'Cronômetro', 'teal'],
  note: [MessageSquare, 'Registrou uma nota', 'blue'],
}
const fields: Record<string, string> = {
  title: 'Título',
  description: 'Descrição',
  status: 'Fase',
  columnId: 'Etapa',
  priority: 'Prioridade',
  labels: 'Etiquetas',
  assignee: 'Responsável',
  position: 'Ordem',
  handoff: 'Próximo passo',
  dueDate: 'Prazo',
  githubIssue: 'Issue',
  githubHash: 'Commit',
  color: 'Cor',
  steps: 'Checklist',
  dependsOn: 'Dependências',
  interventionMemberId: 'Destinatário',
  intervention: 'Intervenção',
  handoffPending: 'Aceite',
  timerStartedAt: 'Cronômetro',
  elapsedSeconds: 'Tempo',
  locked: 'Bloqueio',
}
const clock = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const shortId = (id: string) => (id.length > 23 ? id.slice(0, 10) + '…' + id.slice(-6) : id)
const isTransfer = (a: Activity) => ['handoff', 'accept', 'return'].includes(a.eventKind || '')
export function TaskAudit({
  events,
  sessions,
}: {
  events: Activity[]
  sessions: import('../server/types').Session[]
}) {
  const { agents } = useWorkspace()
  const [only, setOnly] = useState(false)
  const list = only ? events.filter(isTransfer) : events
  return (
    <section className="audit-trail">
      <div className="row">
        <strong>Auditoria</strong>
        <div className="switch end">
          <button className={!only ? 'chosen' : ''} onClick={() => setOnly(false)}>
            Tudo
          </button>
          <button className={only ? 'chosen' : ''} onClick={() => setOnly(true)}>
            Transferências
          </button>
        </div>
      </div>
      {!list.length && <p>{only ? 'Nenhuma transferência registrada.' : 'Sem eventos registrados.'}</p>}
      {list.map((a, i) => {
        const s = sessions.find((s) => s.id === a.sessionId)
        const provider = agents.find((x) => x.name === a.actor)?.provider
        const [Icon, verb, color] = eventsMap[a.eventKind || ''] || [History, '', 'muted']
        const day = date(a.createdAt, true)
        const transfer = isTransfer(a)
        return (
          <div className="audit-event" key={a.id}>
            {(!i || date(list[i - 1].createdAt, true) !== day) && <h4>{day}</h4>}
            <div className="audit-line">
              <span className="audit-icon" style={{ color: 'var(--' + color + ')' }} title={verb || a.action}>
                <Icon size={14} />
              </span>
              <div className="audit-entry">
                <div className="audit-by">
                  <Logo name={a.actor} size={17} />
                  <strong>{a.actor}</strong>
                  <time className="end" dateTime={a.createdAt}>
                    {clock.format(new Date(a.createdAt))}
                  </time>
                </div>
                {(s || a.model || a.sessionId) && (
                  <small>
                    {provider || s?.client || 'MCP'} · {a.model || 'Modelo não informado'}
                  </small>
                )}
                {transfer ? (
                  <div className="transfer-route">
                    <strong style={{ color: 'var(--' + color + ')' }}>{verb}</strong>
                    <span>{a.fromAgent}</span> <ArrowRight size={13} /> <span>{a.toAgent}</span>
                  </div>
                ) : (
                  <p>{a.action.charAt(0).toLocaleUpperCase('pt-BR') + a.action.slice(1)}</p>
                )}
                {a.summary && <blockquote>{a.summary}</blockquote>}
                {!transfer && !!a.changes?.length && (
                  <div className="audit-changes">
                    {a.changes.map((x) => (
                      <span key={x}>{fields[x] || x}</span>
                    ))}
                  </div>
                )}
                {(a.previousHandoff || s || a.sessionId) && (
                  <details>
                    <summary>
                      {s
                        ? 'Sessão · ' + shortId(s.externalId || s.processId)
                        : a.sessionId
                          ? 'Ver sessão'
                          : 'Contexto anterior'}
                    </summary>
                    {s && (
                      <>
                        <small>Cliente · {[s.client, s.environment].filter(Boolean).join(' · ')}</small>
                        {s.externalId && <code>Sessão · {s.externalId}</code>}
                        <code>Conexão · {s.processId}</code>
                      </>
                    )}
                    {a.sessionId && <code>Execução · {a.sessionId}</code>}
                    {a.previousHandoff && <blockquote>Contexto anterior · {a.previousHandoff}</blockquote>}
                  </details>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </section>
  )
}

export function Transfers({
  p,
  t,
  actor,
  run,
  audit,
}: {
  p: Project
  t: Task
  actor: string
  run: Run
  audit: () => void
}) {
  const { sessions, agents } = useWorkspace()
  const [snapshot, setSnapshot] = useState<Task>()
  const [to, setTo] = useState('')
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState(false)
  const active = sessions.find((s) => s.taskId === t.id && s.active)
  const canSend = t.status === 'doing' && !p.locked && !t.locked && !!t.assignee && !t.intervention
  const available = agents.filter(
    (a) =>
      a.name !== t.assignee &&
      (!p.allowedAgents.length || p.allowedAgents.includes(a.name)) &&
      (!p.allowedProviders.length || p.allowedProviders.includes(a.provider)),
  )
  const name = active?.agent || t.lastAgent
  const back = !!t.handoffFrom && to === t.handoffFrom
  const ref = { projectId: p.id, taskId: t.id, agent: t.assignee }
  const prompt =
    'Use o MCP nexo. Consulte get_brief com ' +
    JSON.stringify(ref) +
    '. Se a transferência continuar pendente para você, chame accept_handoff com taskId, agent, version atual e model e clientSessionId reais, se conhecidos. Execute o próximo passo e registre o progresso com update_task.'
  const blocked = snapshot?.version !== t.version || !to || !summary.trim() || busy
  return (
    <section className="transfer-box">
      <div className="row">
        <button className="trail-link" onClick={audit} title="Abrir a auditoria completa da tarefa">
          <History size={15} />
          <span>{name ? (active ? 'Em execução · ' : 'Último agente · ') + name : 'Ver auditoria'}</span>
        </button>
        {canSend && !t.handoffPending && (
          <button
            className="btn end"
            onClick={() => {
              setSnapshot(t)
              setSummary(t.handoff.slice(0, 4000))
              setTo(available.find((a) => a.name === t.handoffFrom)?.name || available[0]?.name || '')
            }}
          >
            <ArrowRightLeft />
            Transferir
          </button>
        )}
      </div>
      {active && (
        <small>
          {[active.client, active.environment].filter(Boolean).join(' · ')} ·{' '}
          {active.model || 'Modelo não informado'}
        </small>
      )}
      {t.handoffPending && (
        <div className="transfer-wait">
          <div className="row">
            <ArrowRightLeft size={16} />
            <strong>Aguardando aceite</strong>
          </div>
          <div className="transfer-route">
            <Logo name={t.handoffFrom} size={18} />
            {t.handoffFrom}
            <ArrowRight size={14} />
            <Logo name={t.assignee} size={18} />
            {t.assignee}
          </div>
          <small>Abra a sessão de destino com o MCP do Nexo e envie a instrução abaixo.</small>
          <Copy label="Copiar instrução de aceite" value={prompt} />
        </div>
      )}
      {snapshot && (
        <Overlay title={'Transferir ' + titleKey(p, t)} locked={busy} close={() => setSnapshot(undefined)}>
          <div className="form">
            <div className="row">
              <Logo name={snapshot.assignee} />
              <strong>{snapshot.assignee}</strong>
              <ArrowRight size={15} />
              <div className="end">
                <Select
                  label="Agente de destino"
                  value={to}
                  items={available.map((a) => ({
                    value: a.name,
                    label: a.name + ' · ' + a.provider,
                    icon: <Logo name={a.name} />,
                  }))}
                  onChange={setTo}
                  placeholder="Escolha um agente"
                />
              </div>
            </div>
            {!available.length && (
              <p className="warning">Cadastre outro agente no projeto ou revise as permissões dos agentes.</p>
            )}
            <label>
              Contexto para a próxima sessão
              <textarea
                rows={5}
                maxLength={4000}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="O que já foi validado? O que falta fazer?"
              />
            </label>
            {snapshot.version !== t.version ? (
              <p className="warning">A tarefa mudou. Reabra a transferência para conferir a nova versão.</p>
            ) : active ? (
              <>
                <p>
                  {active.agent} está trabalhando. Envie a instrução na sessão ativa para que ela registre a
                  transferência e libere a tarefa.
                </p>
                {!blocked && (
                  <Copy
                    label="Copiar pedido de transferência"
                    value={
                      'Use o MCP nexo. Confira a tarefa e execute handoff_task com ' +
                      JSON.stringify({
                        taskId: t.id,
                        agent: t.assignee,
                        version: t.version,
                        toAgent: to,
                        handoff: summary.trim(),
                      }) +
                      '. Informe model e clientSessionId reais quando disponíveis.'
                    }
                  />
                )}
              </>
            ) : (
              <p>O cronômetro será pausado. O próximo agente assume a tarefa quando aceitar pelo MCP.</p>
            )}
            <footer>
              <button className="btn" disabled={busy} onClick={() => setSnapshot(undefined)}>
                Cancelar
              </button>
              {!active && (
                <button
                  className="btn primary"
                  disabled={blocked}
                  onClick={async () => {
                    setBusy(true)
                    const done = await run(
                      'handoff_task',
                      {
                        taskId: t.id,
                        version: snapshot.version,
                        actor,
                        agent: snapshot.assignee,
                        toAgent: to,
                        handoff: summary.trim(),
                      },
                      'Transferência registrada',
                    )
                    setBusy(false)
                    if (done) setSnapshot(undefined)
                  }}
                >
                  {back ? <Undo /> : <Check />}
                  {back ? 'Devolver para ' : 'Transferir para '}
                  {to}
                </button>
              )}
            </footer>
          </div>
        </Overlay>
      )}
    </section>
  )
}
