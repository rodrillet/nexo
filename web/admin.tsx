import { useEffect, useState } from 'react'
import type { Access } from '../server/access'
import type { Health } from '../server/health'
import { providers, stages, type Project, type Stage, type Column } from '../server/types'
import { call, Logo, Overlay, stageNames, time, tabKeys, type Init } from './ui'
import { Select, Colors, useWorkspace, palette, copy } from './controls'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Copy as CopyGlyph,
  LockKeyhole,
  Plus,
  Trash2,
  UsersRound,
  X,
  Tag,
  Columns3,
} from './icons'
import { Base } from './management'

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
      <div role="tablist" onKeyDown={tabKeys} className="tabs setting-tabs">
        {tabs.map(([id, label, Icon]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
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
          if (!(await copy(value))) throw new Error('Não foi possível copiar.')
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
