import { useDraft } from './drafts'
import { useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Plus,
  Trash2,
  CalendarPlus,
  Play,
  CircleCheck,
  Monitor,
  ListChecks,
  ChevronUp,
  ChevronDown,
} from './icons'
import {
  providers,
  type Task,
  type Session,
  type Agent,
  type Project,
  type Stage,
  type Step,
  type Priority,
} from '../server/types'
import { Logo, Overlay, Status, PriorityIcon, priorities, time, titleKey, type Run } from './ui'
import { Select, StepsNav, Colors, Deadline, useWorkspace, copy } from './controls'
import { UsageLine, sum } from './usage'

type Common = { p: Project; close: () => void; run: Run }
export function AgentForm({
  p,
  run,
  close,
  saved,
  initialProvider = 'Codex',
}: Common & { saved?: (a: Agent) => void; initialProvider?: (typeof providers)[number] }) {
  const [provider, setProvider] = useState(initialProvider),
    [name, setName] = useState(''),
    [busy, setBusy] = useState(false)
  const { agents } = useWorkspace()
  const exists = agents.some((a) => a.name.toLowerCase() === name.trim().toLowerCase())
  return (
    <Overlay title="Novo agente" close={close}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim() || exists || busy) return
          setBusy(true)
          const result = await run<Agent>(
            'create_agent',
            { projectId: p.id, name: name.trim(), provider },
            'Agente criado',
          )
          setBusy(false)
          if (result) {
            saved?.(result)
            close()
          }
        }}
      >
        <label>
          Nome do agente
          <input
            autoComplete="off"
            data-focus
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex. Luna, Atlas ou Íris"
          />
        </label>
        {exists && <small className="warning">Já existe um agente com esse nome no projeto.</small>}
        <div className="field">
          Provedor
          <div className="provider-grid">
            {providers.map((x) => (
              <button
                type="button"
                key={x}
                aria-label={x}
                aria-pressed={provider === x}
                onClick={() => setProvider(x)}
              >
                <Logo provider={x} name={x} />
                {x}
              </button>
            ))}
          </div>
        </div>
        <p>
          Use o nome <strong>{name.trim() || 'do agente'}</strong> em todas as sessões MCP deste agente em{' '}
          {p.name}. Você pode cadastrar vários agentes do mesmo provedor.
        </p>
        <footer>
          <button type="button" className="btn" onClick={close}>
            Cancelar
          </button>
          <button className="btn primary" disabled={!name.trim() || busy || exists}>
            Criar agente
          </button>
        </footer>
      </form>
    </Overlay>
  )
}
export function StageSelect({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (id: string) => void
  disabled?: boolean
}) {
  const p = useWorkspace().project!
  return (
    <Select
      label="Etapa"
      value={value}
      items={p.columns.map((c) => ({ value: c.id, label: c.name, icon: <Status value={c.status} /> }))}
      onChange={onChange}
      disabled={disabled}
    />
  )
}
function Checklist({
  steps,
  update,
  edit = false,
  busy = false,
  draft = '',
  setDraft,
}: {
  steps: Step[]
  update: (s: Step[]) => void
  edit?: boolean
  busy?: boolean
  draft?: string
  setDraft?: (s: string) => void
}) {
  const add = () => {
    if (!draft.trim() || steps.length >= 200) return
    update([...steps, { title: draft.trim(), done: false }])
    setDraft?.('')
  }
  function move(i: number, j: number) {
    const copy = steps.slice()
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
    update(copy)
  }
  return (
    <div className="checklist">
      <div className="row">
        <ListChecks size={17} />
        Etapas da tarefa
        <small className="end">
          {steps.filter((s) => s.done).length} de {steps.length}
        </small>
      </div>
      {steps.map((s, i) => (
        <div className="step" key={i}>
          <button
            type="button"
            className="check-step"
            title="Alterar conclusão"
            role="checkbox"
            aria-checked={s.done}
            disabled={busy}
            onClick={() => update(steps.map((x, n) => (n === i ? { ...x, done: !x.done } : x)))}
          >
            <span>{s.done && <Check size={13} />}</span>
            {s.title}
          </button>
          {edit && (
            <>
              <button
                type="button"
                className="icon tiny"
                title="Subir"
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
              >
                <ChevronUp />
              </button>
              <button
                type="button"
                className="icon tiny"
                title="Descer"
                disabled={i === steps.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ChevronDown />
              </button>
              <button
                type="button"
                className="icon tiny"
                title="Remover etapa"
                onClick={() => update(steps.filter((_, j) => i !== j))}
              >
                <Trash2 />
              </button>
            </>
          )}
        </div>
      ))}
      {edit && steps.length < 200 && (
        <div className="row">
          <input
            aria-label="Nova etapa"
            maxLength={512}
            placeholder="Adicionar etapa com Enter"
            value={draft}
            onChange={(e) => setDraft?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                e.preventDefault()
                add()
              }
            }}
          />
          <button
            className="btn"
            type="button"
            aria-label="Adicionar etapa"
            onMouseDown={(e) => e.preventDefault()}
            onClick={add}
          >
            <Plus />
          </button>
        </div>
      )}
    </div>
  )
}
export function TaskForm({
  p,
  t,
  status,
  columnId,
  agents,
  close: exit,
  run,
  actor,
  stale,
}: {
  t?: Task
  status: Stage
  columnId?: string
  agents: string[]
  actor: string
  stale: boolean
} & Common) {
  const ctx = useWorkspace()
  const [index, go] = useState(0),
    [agentForm, setAgentForm] = useState(false)
  const {
    gate,
    notice,
    fields,
    set,
    busy,
    close,
    submit: send,
  } = useDraft(
    { projectId: p.id, taskId: t?.id ?? null },
    t?.version ?? null,
    {
      title: t?.title || '',
      description: t?.description || '',
      labels: t?.labels.join(', ') || '',
      color: t?.color || '',
      deps: t?.dependsOn || [],
      request: t?.intervention || '',
      interventionMemberId: t?.interventionMemberId ?? null,
      stage: t?.columnId || columnId || status,
      priority: t?.priority || 'medium',
      agent: t?.assignee || '',
      due: t?.dueDate || '',
      steps: t?.steps || [],
      handoff: t?.handoff || '',
      draft: '',
    },
    exit,
    stale,
  )
  const {
    title,
    description,
    labels,
    color,
    deps,
    request,
    interventionMemberId,
    stage,
    priority,
    agent,
    due,
    steps,
    handoff,
    draft,
  } = fields
  const recipients = ctx.recipients
  const recipientNames = new Map<string, number>()
  for (const { name } of recipients) recipientNames.set(name, (recipientNames.get(name) ?? 0) + 1)
  const assigned = [...new Set([...agents, actor, ...(agent ? [agent] : [])])]
  const valid = !!title.trim() && !busy && !stale
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!valid) return
    await send(run, actor)
  }
  const dialog = {
    kind: 'wizard',
    title: t ? 'Editar ' + titleKey(p, t) : 'Nova tarefa',
    close,
    locked: busy,
  }
  if (gate) return <Overlay {...dialog}>{gate}</Overlay>
  return (
    <Overlay {...dialog}>
      <form
        className="flow"
        inert={busy}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            e.currentTarget.requestSubmit()
          } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.defaultPrevented) {
            e.preventDefault()
            if (valid) go(Math.min(2, index + 1))
          }
        }}
      >
        <StepsNav
          names={['Tarefa', 'Responsável e prazo', 'Plano de trabalho']}
          index={index}
          go={go}
          allowed={!!title.trim()}
        />
        <div className="flow-fields">
          {index === 0 && (
            <>
              {!t && !!p.templates?.length && (
                <label>
                  Modelo
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const m = p.templates?.find((x) => x.name === e.target.value)
                      if (!m) return
                      if (m.title && !title) set('title')(m.title)
                      set('description')(m.description)
                      set('labels')(m.labels.join(', '))
                      set('priority')(m.priority)
                      set('steps')(m.steps.map((s) => ({ title: s, done: false })))
                    }}
                  >
                    <option value="">Sem modelo</option>
                    {p.templates.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Título
                <input
                  data-focus
                  autoFocus
                  required
                  maxLength={512}
                  value={title}
                  onChange={(e) => set('title')(e.target.value)}
                  placeholder="O que precisa ser feito?"
                />
              </label>
              <label>
                Descrição
                <textarea
                  rows={4}
                  maxLength={131072}
                  value={description}
                  onChange={(e) => set('description')(e.target.value)}
                  placeholder="Objetivo, contexto e critérios de conclusão"
                />
              </label>
              <label>
                Etiquetas
                <input
                  maxLength={131072}
                  value={labels}
                  onChange={(e) => set('labels')(e.target.value)}
                  placeholder="Separe por vírgulas, ex. API, Backend"
                />
              </label>
              {!!Object.keys(p.labelColors).length && (
                <div className="checks">
                  {Object.keys(p.labelColors).map((k) => {
                    const list = labels
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                    return (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={list.includes(k)}
                        onClick={() =>
                          set('labels')(
                            (list.includes(k) ? list.filter((v) => v !== k) : [...list, k]).join(', '),
                          )
                        }
                      >
                        {k}
                      </button>
                    )
                  })}
                </div>
              )}
              <div className="field">
                Cor do cartão
                <Colors auto value={color} change={set('color')} />
              </div>
            </>
          )}
          {index === 1 && (
            <>
              <div className="field">
                Responsável
                <Select
                  label="Responsável"
                  value={agent}
                  onChange={set('agent')}
                  items={[
                    { value: '', label: 'Sem responsável', icon: <Logo /> },
                    ...assigned.map((name) => ({
                      value: name,
                      label: name,
                      detail: ctx.agents.find((a) => a.name === name)?.provider,
                      icon: <Logo name={name} />,
                    })),
                  ]}
                  extra={{ text: 'Criar um agente', click: () => setAgentForm(true) }}
                />
              </div>
              <div className="grid">
                <div className="field">
                  Etapa
                  <StageSelect value={stage} onChange={set('stage')} />
                </div>
                <div className="field">
                  Prazo
                  <Deadline value={due} change={set('due')} />
                </div>
              </div>
              <div className="field">
                Prioridade
                <div className="priorities">
                  {(Object.keys(priorities) as Priority[]).map((x) => (
                    <button
                      key={x}
                      type="button"
                      aria-pressed={x === priority}
                      onClick={() => set('priority')(x)}
                    >
                      <PriorityIcon value={x} />
                      {priorities[x]}
                    </button>
                  ))}
                </div>
              </div>
              <button type="button" className="add-agent" onClick={() => setAgentForm(true)}>
                <Plus size={16} />
                Novo agente em {p.name}
              </button>
            </>
          )}
          {index === 2 && (
            <>
              <div className="field">
                Dependências
                <Select
                  label="Adicionar dependência"
                  value=""
                  placeholder="Aguardar outra tarefa"
                  disabled={deps.length >= 100}
                  onChange={(id) => set('deps')([...deps, id])}
                  items={ctx.tasks
                    .filter((x) => x.id !== t?.id && !deps.includes(x.id))
                    .map((x) => ({
                      value: x.id,
                      label: p.key + '-' + x.number + ' · ' + x.title,
                      icon: <Status value={x.status} />,
                    }))}
                />
                {deps.map((id) => (
                  <button
                    key={id}
                    className="row dep"
                    type="button"
                    onClick={() => set('deps')(deps.filter((v) => v !== id))}
                  >
                    {ctx.tasks.find((x) => x.id === id)?.title || id}
                    <Trash2 size={14} />
                  </button>
                ))}
              </div>
              <label>
                Solicitar intervenção
                <input
                  placeholder="Ex. Preciso da aprovação do orçamento"
                  maxLength={4000}
                  value={request}
                  onChange={(e) => set('request')(e.target.value)}
                />
                <small>Preencha para pausar a fila e sinalizar em Minhas tarefas.</small>
              </label>
              {request.trim() && (recipients.length > 0 || interventionMemberId) && (
                <div className="field">
                  Destinatário
                  <Select
                    label="Destinatário"
                    value={interventionMemberId ?? ''}
                    placeholder="Destinatário indisponível"
                    onChange={(id) => set('interventionMemberId')(id || null)}
                    items={[
                      { value: '', label: 'Geral' },
                      ...recipients.map(({ name, id }) => ({
                        value: id,
                        label: recipientNames.get(name)! > 1 ? name + ' · ' + id.slice(0, 6) : name,
                        icon: <Logo name={name} />,
                      })),
                    ]}
                  />
                </div>
              )}
              <Checklist steps={steps} update={set('steps')} draft={draft} setDraft={set('draft')} edit />
              <label>
                Próximo passo
                <textarea
                  rows={4}
                  maxLength={131072}
                  value={handoff}
                  onChange={(e) => set('handoff')(e.target.value)}
                  placeholder="Onde retomar, decisões e bloqueios da sessão anterior"
                />
              </label>
              <small>O agente recebe essas informações pelo MCP ao retomar a tarefa.</small>
            </>
          )}
        </div>
        {notice}
        <footer>
          {index > 0 ? (
            <button type="button" className="btn" onClick={() => go(index - 1)}>
              <ArrowLeft />
              Voltar
            </button>
          ) : (
            <button type="button" className="btn" onClick={close}>
              Cancelar
            </button>
          )}
          <div className="spacer" />
          <button
            className={'btn ' + (index === 2 ? 'primary' : 'quick-save')}
            disabled={!valid}
            title="Salvar agora (⌘ Enter)"
          >
            {busy ? 'Salvando…' : t ? 'Salvar alterações' : 'Criar tarefa'}
          </button>
          {index < 2 && (
            <button className="btn primary" type="button" disabled={!valid} onClick={() => go(index + 1)}>
              Continuar
              <ArrowRight />
            </button>
          )}
        </footer>
      </form>
      {agentForm && (
        <AgentForm {...{ p, run }} close={() => setAgentForm(false)} saved={(a) => set('agent')(a.name)} />
      )}
    </Overlay>
  )
}
export function Plan({ t, run, actor }: { t: Task; run: Run; actor: string }) {
  const [busy, setBusy] = useState(false)
  return t.steps?.length ? (
    <Checklist
      busy={busy}
      steps={t.steps}
      update={async (steps) => {
        setBusy(true)
        await run('update_task', { taskId: t.id, version: t.version, actor, steps })
        setBusy(false)
      }}
    />
  ) : null
}
function SessionKey({ label, value }: { label: string; value: string }) {
  const [copied, show] = useState(false)
  return (
    <div className="session-key">
      <Monitor size={14} />
      {label} <code>{value}</code>
      <button
        className="icon tiny end"
        aria-label={'Copiar ' + label}
        title={copied ? 'Copiado' : 'Copiar ' + label}
        onClick={async () => {
          try {
            if (!(await copy(value))) throw new Error('Não foi possível copiar.')
            show(true)
            setTimeout(() => show(false), 1800)
          } catch {
            show(false)
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  )
}
export function Runs({ t, rows }: { t: Task; rows: Session[] }) {
  const used = sum(rows)
  return (
    <section className="runs">
      {used && (
        <UsageLine usage={used}>
          <Monitor size={16} />
          Tokens e custo estimado
        </UsageLine>
      )}
      <div className="row">
        <CalendarPlus size={16} />
        Criada por {t.createdBy} <small className="end">{time(t.createdAt)}</small>
      </div>
      {t.startedAt && (
        <div className="row">
          <Play size={16} />
          Primeiro início<small className="end">{time(t.startedAt)}</small>
        </div>
      )}
      {t.completedAt && (
        <div className="row">
          <CircleCheck size={16} />
          Concluída<small className="end">{time(t.completedAt)}</small>
        </div>
      )}
      <h3>Sessões da tarefa</h3>
      {!rows.length && <p>Sem sessões MCP registradas. Ações manuais aparecem no histórico.</p>}
      {rows.map((s) => (
        <article key={s.id}>
          <div className="row">
            <Logo name={s.agent} />
            <strong>{s.agent}</strong>
            <small>
              {[s.client, s.environment, s.provider].filter(Boolean).join(' · ')} ·{' '}
              {s.model || 'Modelo não informado'}
            </small>
            <span className={'run-state end ' + (s.active ? 'done' : '')}>
              {s.active ? 'Em execução' : 'Inativa'}
            </span>
          </div>
          <div className="row">
            {s.id === t.createdSessionId && <strong>Criou a tarefa</strong>}
            {s.id === t.startedSessionId && <strong>Iniciou a tarefa</strong>}
            <small>{time(s.startedAt)}</small>
          </div>
          {s.usage && <UsageLine usage={s.usage} />}
          {s.externalId && <SessionKey label="ID do cliente" value={s.externalId} />}
          <SessionKey label="Sessão local" value={s.processId} />
          {s.active && (
            <details>
              <summary>Transferir execução</summary>
              <p>
                Peça ao agente ativo para enviar o próximo passo com <code>handoff_task</code>. Na outra
                sessão, use <code>get_brief</code> e <code>accept_handoff</code>.
              </p>
              <SessionKey label="Execução" value={s.id} />
            </details>
          )}
          <small>
            {s.endedAt ? 'Encerrada em ' + time(s.endedAt) : 'Último sinal em ' + time(s.lastSeenAt)}
          </small>
        </article>
      ))}
    </section>
  )
}
