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
import { StepsNav, useWorkspace, Select, native } from './controls'
import { AgentForm } from './task-flow'
import { RepositoryMonitor } from './github'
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
          if (!native('nexoCopy', s)) await navigator.clipboard.writeText(s)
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
  const [index, go] = useState(0),
    [method, choose] = useState('codex'),
    [who, setAgent] = useState(agent && agent !== '-' ? agent : agents[0]?.name || ''),
    [add, show] = useState(false)
  const cli = init.config.mcpServers.nexo
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  const args = [cli.command, ...cli.args].map(quote).join(' ')
  const config =
    method === 'json'
      ? JSON.stringify(init.config, null, 2)
      : method === 'http'
        ? init.mcpUrl || 'Servidor HTTP indisponível. Verifique a porta 47831.'
        : (method === 'codex' ? 'codex mcp add nexo -- ' : 'claude mcp add --scope user nexo -- ') + args
  const prompt =
    p &&
    'Use o MCP nexo e o projeto ' +
      p.name +
      ' (' +
      p.id +
      '). Use o nome de agente ' +
      (who || 'que foi atribuído a você') +
      '. Consulte get_context antes de agir. Use claim_next para assumir ou retomar a tarefa. Envie o ID real da sessão em clientSessionId se estiver disponível. Leia get_task e as etapas. Persista decisões e próximo passo em handoff, análises em add_note e avanço em update_task. Inclua a chave da tarefa no commit e no PR. Ao interromper, use release_session. Não publique sem autorização.'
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
              <h3>Onde você quer usar o Nexo?</h3>
              <div className="client-grid">
                {[
                  ['codex', 'Codex', 'Terminal'],
                  ['claude', 'Claude Code', 'Terminal'],
                  ['json', 'Outro cliente', 'JSON · stdio'],
                  ['http', 'Servidor local', 'HTTP · Bearer'],
                ].map(([id, label, sub]) => (
                  <button key={id} aria-pressed={id === method} onClick={() => choose(id)}>
                    {id === 'json' ? (
                      <PlugZap />
                    ) : id === 'http' ? (
                      <Monitor />
                    ) : (
                      <Logo name={id} provider={id} size={26} />
                    )}
                    <div>
                      <strong>{label}</strong>
                      <small>{sub}</small>
                    </div>
                    {id === method && <Check className="end" />}
                  </button>
                ))}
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
                {method === 'json'
                  ? 'Adicione o servidor ao JSON do cliente'
                  : method === 'http'
                    ? 'Configure um cliente Streamable HTTP'
                    : 'Execute no Terminal uma vez'}
              </h3>
              <pre>{config}</pre>
              <div className="row">
                {(method !== 'http' || init.mcpUrl) && (
                  <CopyText
                    content={config}
                    text={
                      method === 'http' ? 'Copiar URL' : method === 'json' ? 'Copiar JSON' : 'Copiar comando'
                    }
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
                {method === 'http'
                  ? 'Informe a chave no campo Bearer do cliente. Ela concede acesso aos seus projetos e às ferramentas do GitHub. Mantenha-a privada.'
                  : 'Se o servidor nexo já estiver registrado, abra uma nova sessão. Peça ao agente para usar list_projects e confirmar o projeto correto.'}
              </p>
            </>
          )}
          {index === 2 &&
            (p ? (
              <>
                <div className="field">
                  Escolha quem vai trabalhar em {p.name}
                  <Select
                    label="Agente"
                    value={who}
                    items={agents.map((a) => ({
                      label: a.name,
                      value: a.name,
                      detail: a.provider,
                      icon: <Logo name={a.name} />,
                    }))}
                    onChange={setAgent}
                    extra={{ text: 'Novo agente', click: () => show(true) }}
                  />
                </div>
                <div className="row">
                  <button className="btn" onClick={() => show(true)}>
                    <Plus />
                    Novo agente
                  </button>
                  <div className="spacer" />
                  <CopyText content={prompt!} text="Copiar instrução" />
                </div>
                <p>{prompt}</p>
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
      {add && p && <AgentForm p={p} run={run} close={() => show(false)} saved={(a) => setAgent(a.name)} />}
    </Overlay>
  )
}
