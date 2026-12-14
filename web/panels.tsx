import { useState } from 'react'
import {
  Pencil,
  RefreshCw,
  ArrowUpRight,
  Copy,
  Check,
  Plus,
  ArrowLeft,
  ArrowRight,
  PlugZap,
  Monitor,
  Radio,
} from './icons'
import type { Project } from '../server/types'
import { Overlay, Logo, ProjectIcon, github, call, type Run, type GH, type Init } from './ui'
import { StepsNav, useWorkspace, Select, copy } from './controls'
import { AgentForm } from './task-flow'
import { RepositoryMonitor } from './github'
import './agents.css'
export function GitHubPanel({
  p,
  gh,
  close,
  edit,
  run,
  recheck,
}: {
  p: Project
  gh: GH
  close: () => void
  edit: () => void
  run: Run
  recheck: () => Promise<void>
}) {
  const [operation, setOperation] = useState<'pull' | 'sync' | 'auth' | null>(null),
    busy = operation !== null,
    [summary, setSummary] = useState('')
  async function execute(action: 'pull' | 'sync' | 'auth') {
    setOperation(action)
    setSummary('')
    try {
      if (action === 'auth') {
        await recheck()
        return
      }
      if (action === 'sync') {
        const r = await run<{ added: number; updated: number }>('github_sync', { projectId: p.id })
        if (r) setSummary(r.added + ' vínculos criados e ' + r.updated + ' atualizados.')
        return
      }
      const res = await run<{ created: number; updated: number; comments: number; conflicts: number[] }>(
        'github_pull',
        { projectId: p.id },
      )
      if (res)
        setSummary(
          res.created +
            ' novas issues, ' +
            res.updated +
            ' atualizações e ' +
            res.comments +
            ' comentários.' +
            (res.conflicts.length
              ? ' Confira bloqueios ou alterações concorrentes em ' +
                res.conflicts.map((n) => '#' + n).join(', ') +
                '.'
              : ''),
        )
    } finally {
      setOperation(null)
    }
  }
  return (
    <Overlay title="GitHub" close={close} kind={p.repo ? 'gh-window' : ''}>
      <section className="form">
        <div className="row">
          {github(22)}
          {gh.connected ? '@' + gh.login : 'Sem autenticação'}
          <button
            className="icon end"
            title="Verificar acesso"
            disabled={busy}
            onClick={() => execute('auth')}
          >
            <RefreshCw />
          </button>
        </div>
        {!gh.connected && (
          <p>
            Para acessar repositórios privados e publicar issues, execute <code>gh auth login</code> no
            Terminal do Mac. Depois, verifique o acesso.
          </p>
        )}
        <div className="row">
          <ProjectIcon p={p} />
          <strong>{p.name}</strong>
          <button className="btn end" onClick={edit}>
            <Pencil />
            {p.repo ? 'Editar' : 'Vincular repositório'}
          </button>
        </div>
        {p.repo && (
          <a href={'https://github.com/' + p.repo} rel="noreferrer" target="_blank">
            {github()}
            {p.repo}
            <ArrowUpRight size={14} />
          </a>
        )}
        {p.repo ? (
          <RepositoryMonitor projectId={p.id} key={p.repo} />
        ) : (
          <p>Conecte o projeto para acompanhar issues, pull requests, verificações e versões.</p>
        )}
        {p.repo && (
          <small>
            Use a chave da tarefa em commits, branches e issues. A busca atualiza vínculos. A importação cria
            ou atualiza tarefas e comentários locais.
          </small>
        )}
        {!!summary && <p role="status">{summary}</p>}
        {p.repo && (
          <footer>
            <button disabled={busy || p.locked} className="btn" onClick={() => execute('sync')}>
              {operation === 'sync' ? 'Buscando…' : 'Buscar eventos'}
            </button>
            <button disabled={busy || p.locked} className="btn primary" onClick={() => execute('pull')}>
              <RefreshCw />
              {operation === 'pull' ? 'Importando…' : 'Importar do GitHub'}
            </button>
          </footer>
        )}
      </section>
    </Overlay>
  )
}
function CopyText({
  content,
  text = 'Copiar',
}: {
  content: string | (() => Promise<string>)
  text?: string
}) {
  const [done, setDone] = useState('')
  return (
    <button
      type="button"
      className="btn"
      onClick={async () => {
        try {
          const s = typeof content === 'string' ? content : await content()
          if (!(await copy(s))) throw new Error('Não foi possível copiar.')
          setDone('Copiado')
        } catch {
          setDone('Erro ao copiar')
        }
        setTimeout(() => setDone(''), 1900)
      }}
    >
      {done === 'Copiado' ? <Check /> : <Copy />}
      {done || text}
    </button>
  )
}
const clients = [
  ['codex', 'Codex', 'Terminal', 'Codex'],
  ['claude', 'Claude Code', 'Terminal', 'Claude'],
  ['agy', 'Antigravity CLI', 'Terminal · agy', 'Antigravity'],
  ['antigravity', 'Antigravity IDE', 'Editor · JSON', 'Antigravity'],
  ['json', 'Outro cliente', 'JSON · stdio', undefined],
  ['http', 'Servidor local', 'HTTP · Bearer', undefined],
] as const
type Client = (typeof clients)[number]
type InstallOutcome = {
  client: string
  mcp: 'installed' | 'current' | 'missing' | 'failed'
  instructions: string | null
  detail?: string
}
const installLabels = {
  installed: 'Instalado',
  current: 'Já configurado',
  missing: 'Não encontrado',
  failed: 'Falhou',
}
const cliCommands = {
  codex: 'codex mcp add nexo -- ',
  claude: 'claude mcp add --scope user nexo -- ',
  agy: 'agy mcp add --type stdio nexo -- ',
}

export function MCP({
  init,
  close,
  p,
  run,
  agent,
  online,
}: {
  init: Init
  close: () => void
  p?: Project
  run: Run
  agent: string
  online: boolean
}) {
  const { agents, sessions } = useWorkspace()
  const existing = agents.find((a) => a.name === agent)
  const [index, go] = useState(0),
    [client, choose] = useState<Client>(() =>
      existing ? (clients.find((c) => c[3] === existing.provider) ?? clients[4]) : clients[0],
    ),
    [selected, setAgent] = useState(existing?.name || ''),
    [add, show] = useState(false)
  const [installing, setInstalling] = useState(false),
    [installed, setInstalled] = useState<InstallOutcome[]>()
  async function installAll() {
    setInstalling(true)
    try {
      setInstalled(await call<InstallOutcome[]>('install_agents'))
    } catch (e) {
      setInstalled([
        { client: 'Instalação', mcp: 'failed', instructions: null, detail: (e as Error).message },
      ])
    } finally {
      setInstalling(false)
    }
  }
  const [method, clientName, , provider] = client
  const json = method === 'json' || method === 'antigravity'
  const available = agents.filter((a) => !provider || a.provider === provider)
  const who = available.find((a) => a.name === selected)?.name || available[0]?.name || ''
  const blocked =
    !!p &&
    !!(
      (provider && p.allowedProviders.length && !p.allowedProviders.includes(provider)) ||
      (who && p.allowedAgents.length && !p.allowedAgents.includes(who))
    )
  const cli = init.config.mcpServers.nexo
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  const args = [cli.command, ...cli.args].map(quote).join(' ')
  const installCommand = args + ' install'
  const config = json
    ? JSON.stringify(init.config, null, 2)
    : method === 'http'
      ? init.mcpUrl || 'Servidor HTTP indisponível. Verifique a porta 47831.'
      : cliCommands[method] + args
  const prompt =
    p &&
    'Use o MCP nexo e o projeto ' +
      p.name +
      ' (' +
      p.id +
      '). Use o nome de agente ' +
      (who || 'que foi atribuído a você') +
      '. Use get_brief, depois accept_handoff ou claim_next. Prefira compact: true em escritas compatíveis. Envie model e clientSessionId reais quando disponíveis. Leia get_task só se faltar contexto. Marque etapas com stepOps e registre evidência e próximo passo em update_task; conclua só com todas as etapas verificadas. Inclua a chave no commit e no PR. Transfira ou devolva com handoff_task. Para pausar, use release_session. Não publique sem autorização.'
  return (
    <Overlay title="Conectar agentes por MCP" close={close} kind="wizard">
      <div className="flow">
        <StepsNav names={['Cliente', 'Conexão', 'Orquestração']} index={index} go={go} allowed />
        <div className="flow-fields">
          {index === 0 && (
            <>
              <div className="row">
                <Radio size={18} className={online ? 'done' : 'warning'} />
                <strong>{online ? 'Banco conectado' : 'Banco offline'}</strong>
                <small className="end">{init.mcpUrl ? 'MCP local ativo' : 'HTTP indisponível'}</small>
              </div>
              <div className="install-all">
                <div>
                  <strong>Instalar em todos os agentes</strong>
                  <small>
                    Registra o MCP no Claude Code, Codex, Antigravity, Gemini e Cursor encontrados neste Mac e
                    grava a instrução para usarem sempre o Nexo. Pelo terminal: <code>{installCommand}</code>
                  </small>
                </div>
                <button className="btn primary" disabled={installing} onClick={() => void installAll()}>
                  {installing ? 'Instalando…' : 'Instalar'}
                </button>
              </div>
              {installed && (
                <ul className="install-result" aria-label="Resultado da instalação">
                  {installed.map((r) => (
                    <li key={r.client} className={r.mcp}>
                      <strong>{r.client}</strong>
                      <span>{installLabels[r.mcp]}</span>
                      {r.detail && <small>{r.detail}</small>}
                    </li>
                  ))}
                </ul>
              )}
              <h3>Ou configure um cliente</h3>
              <div className="client-grid">
                {clients.map((option) => {
                  const [id, label, sub, brand] = option
                  return (
                    <button
                      key={id}
                      aria-label={label}
                      aria-pressed={id === method}
                      onClick={() => choose(option)}
                    >
                      {id === 'json' ? (
                        <PlugZap />
                      ) : id === 'http' ? (
                        <Monitor />
                      ) : (
                        <Logo name={label} provider={brand} size={26} />
                      )}
                      <div>
                        <strong>{label}</strong>
                        <small>{sub}</small>
                      </div>
                      {id === method && <Check className="end" />}
                    </button>
                  )
                })}
              </div>
              <small>
                Os clientes stdio podem iniciar o Nexo por conta própria. O servidor HTTP funciona enquanto o
                app estiver na barra de menus.
              </small>
            </>
          )}
          {index === 1 && (
            <>
              <h3>
                {method === 'antigravity'
                  ? 'Conecte o Antigravity IDE'
                  : method === 'agy'
                    ? 'Conecte o Antigravity CLI'
                    : method === 'json'
                      ? 'Adicione o servidor ao JSON do cliente'
                      : method === 'http'
                        ? 'Configure um cliente Streamable HTTP'
                        : 'Execute no Terminal uma vez'}
              </h3>
              {method === 'agy' && (
                <p>
                  No Terminal, execute o comando uma vez. Ele cria ou atualiza a entrada <code>nexo</code> no
                  Antigravity.
                </p>
              )}
              {method === 'antigravity' && (
                <p>
                  Abra as configurações de servidores MCP do editor e edite o JSON. Se já houver outros
                  servidores, adicione apenas a entrada <code>nexo</code> dentro de <code>mcpServers</code>.
                </p>
              )}
              <pre>{config}</pre>
              <div className="row">
                {(method !== 'http' || init.mcpUrl) && (
                  <CopyText
                    content={config}
                    text={method === 'http' ? 'Copiar URL' : json ? 'Copiar JSON' : 'Copiar comando'}
                  />
                )}
                {method === 'http' && init.mcpUrl && (
                  <CopyText
                    text="Copiar token"
                    content={async () => (await call<{ token: string }>('mcp_key')).token}
                  />
                )}
              </div>
              <p>
                {method === 'agy' ? (
                  <>
                    Confira com <code>agy mcp list</code>. Abra uma nova sessão e peça ao agente para
                    consultar <code>list_projects</code>.
                  </>
                ) : method === 'antigravity' ? (
                  'Salve, atualize a lista de servidores MCP e abra uma nova conversa. Peça ao agente para consultar list_projects.'
                ) : method === 'http' ? (
                  'Informe a chave no campo Bearer do cliente. Ela concede acesso aos seus projetos e às ferramentas do GitHub. Mantenha-a privada.'
                ) : (
                  'Se o servidor nexo já estiver registrado, abra uma nova sessão. Peça ao agente para usar list_projects e confirmar o projeto correto.'
                )}
              </p>
            </>
          )}
          {index === 2 &&
            (p ? (
              <>
                {provider && !available.length ? (
                  <div className="row">
                    <Logo name={clientName} provider={provider} size={32} />
                    <div>
                      <strong>Crie um agente para {clientName}</strong>
                      <p>Escolha um nome para acompanhar as sessões e transferências em {p.name}.</p>
                    </div>
                  </div>
                ) : (
                  <div className="field">
                    Escolha quem vai trabalhar em {p.name}
                    <Select
                      label="Agente"
                      value={who}
                      items={available.map((a) => ({
                        label: a.name,
                        value: a.name,
                        detail: a.provider,
                        icon: <Logo name={a.name} />,
                      }))}
                      onChange={setAgent}
                      extra={{ text: 'Novo agente', click: () => show(true) }}
                    />
                  </div>
                )}
                <div className="row">
                  <button className="btn" onClick={() => show(true)}>
                    <Plus />
                    Novo agente
                  </button>
                  <div className="spacer" />
                  {!blocked && (!provider || who) && <CopyText content={prompt!} text="Copiar instrução" />}
                </div>
                {blocked ? (
                  <p className="warning">
                    O projeto restringe este agente ou provedor. Confira as permissões em Opções do projeto.
                  </p>
                ) : (
                  (!provider || who) && <p>{prompt}</p>
                )}
                <h3>Como os agentes trabalham</h3>
                <ol className="agent-flow">
                  <li>
                    <b>Descobrem</b> o projeto e a próxima tarefa com get_brief.
                  </li>
                  <li>
                    <b>Assumem</b> com claim_next ou accept_handoff; o cronômetro começa sozinho e urgentes
                    passam à frente.
                  </li>
                  <li>
                    <b>Registram</b> cada etapa com stepOps, a evidência e o próximo passo em update_task.
                  </li>
                  <li>
                    <b>Entregam</b> com a chave no commit e no PR; o PR move a tarefa para revisão e o merge
                    conclui quando todas as etapas estão marcadas.
                  </li>
                  <li>
                    <b>Passam adiante</b> com handoff_task ou pausam com release_session.
                  </li>
                </ol>
                <small>
                  {sessions.filter((s) => s.active).length} sessões em execução neste projeto. Consulte a aba
                  Sessões de cada tarefa para ver os identificadores.
                </small>
              </>
            ) : (
              <p>Crie seu primeiro projeto para gerar a instrução de trabalho.</p>
            ))}
        </div>
        <footer>
          {index > 0 && (
            <button className="btn" onClick={() => go(index - 1)}>
              <ArrowLeft />
              Voltar
            </button>
          )}
          <div className="spacer" />
          <button className="btn primary" onClick={() => (index === 2 ? close() : go(index + 1))}>
            {index === 2 ? 'Concluir' : 'Continuar'}
            <ArrowRight />
          </button>
        </footer>
      </div>
      {add && p && (
        <AgentForm
          p={p}
          run={run}
          initialProvider={provider}
          close={() => show(false)}
          saved={(a) => setAgent(a.name)}
        />
      )}
    </Overlay>
  )
}
