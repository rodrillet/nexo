import { useRef, useState } from 'react'
import { version } from '../server/version'
import {
  Monitor,
  Database,
  Cloud,
  Server,
  ChevronRight,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
  LockKeyhole,
  Camera,
  Trash2,
  Sun,
  Moon,
  Keyboard,
  UserRound,
  Settings2,
  Globe,
  ArrowRight,
} from './icons'
import { Overlay, Logo, call, tabKeys, type Init, type Prefs } from './ui'
import { native, Select } from './controls'
import type { Project } from '../server/types'
const methods = [
  { id: 'native', label: 'Neste Mac', icon: Monitor, sub: 'PostgreSQL nativo ou Docker' },
  { id: 'vps', label: 'Nova VPS', icon: Cloud, sub: 'PostgreSQL, Redis e MCP' },
  { id: 'ssh', label: 'Túnel SSH', icon: Server, sub: 'Usar um banco no servidor' },
  { id: 'direct', label: 'PostgreSQL ou VPN', icon: Globe, sub: 'Conectar por IP ou domínio' },
]
async function restart() {
  if (!native('nexoRestart', 'restart')) {
    await call('reconnect')
    location.reload()
  }
}
export function Setup({
  init,
  first = false,
  onBusy,
}: {
  init: Init
  first?: boolean
  onBusy?: (v: boolean) => void
}) {
  const { managed, active, available } = init.connections
  const [mode, setMode] = useState(''),
    [saved, select] = useState(''),
    [busy, W] = useState(false),
    [status, S] = useState(''),
    [error, E] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const [tls, setTls] = useState(true),
    [publish, publishDomain] = useState(false),
    [bootstrap, B] = useState(false)
  const local = mode === 'native' || mode === 'docker'
  const install = local || mode === 'vps'
  const ssh = mode === 'ssh' || mode === 'vps'
  const method = methods.find((x) => x.id === (local ? 'native' : mode))
  const submit = async (save: boolean) => {
    if (!form.current?.reportValidity()) return
    const fields = Object.fromEntries(new FormData(form.current)) as Record<string, string>
    if (busy) return
    onBusy?.(true)
    W(true)
    E('')
    S(
      mode === 'vps'
        ? 'Instalando os serviços da VPS e verificando a conexão…'
        : install
          ? 'Instalando PostgreSQL. Isso pode levar alguns minutos…'
          : 'Verificando o banco e as permissões…',
    )
    try {
      await call('configure', {
        ...fields,
        mode,
        port: fields.port ? Number(fields.port) : undefined,
        saved: saved || undefined,
        tls,
        bootstrap: (mode === 'vps' || mode === 'native') && bootstrap,
        save,
      })
      if (save) {
        S('Conexão salva. Reiniciando…')
        await restart()
      } else S('Banco verificado. Tudo pronto para conectar.')
    } catch (e) {
      S('')
      E((e as Error).message)
    } finally {
      W(false)
      onBusy?.(false)
    }
  }
  return (
    <div className={'setup ' + (first ? 'welcome' : '')}>
      {first && (
        <>
          <img src="mark.svg" width="48" height="48" alt="Nexo" />
          <h1>{init.startupError ? 'Restabelecer conexão' : 'Configure seu Nexo'}</h1>
          <p>
            {init.startupError || 'Escolha onde guardar projetos, tarefas e sessões. Você controla os dados.'}
          </p>
        </>
      )}
      {active && !mode && (
        <div className="connection-summary">
          <Database size={19} />
          <div>
            <strong>{active.name}</strong>
            <small>
              {active.ssh ? 'Túnel SSH' : 'PostgreSQL'} · {active.db} · {active.port}
            </small>
          </div>
          <span className="end">{init.configured ? 'Em uso' : 'Offline'}</span>
        </div>
      )}
      {init.startupError && (
        <button className="btn" onClick={restart}>
          <RefreshCw />
          Tentar novamente
        </button>
      )}
      {managed ? (
        <p>
          Conexão definida por NEXO_DATABASE_URL. Para configurá-la no app, remova essa variável e reinicie.
        </p>
      ) : !mode ? (
        <>
          <div className="setup-grid">
            {methods.map(({ id, icon: Icon, label, sub }) => (
              <button key={id} onClick={() => setMode(id)}>
                <Icon />
                <div>
                  <strong>{label}</strong>
                  <small>{sub}</small>
                </div>
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
          {!!available.length && (
            <div className="field">
              Conexões anteriores
              {available.map((p) => (
                <button
                  key={p.id}
                  className="btn"
                  onClick={() => {
                    select(p.id)
                    setMode('saved')
                  }}
                >
                  <Database />
                  {p.name} · {p.db}
                  <ChevronRight className="end" />
                </button>
              ))}
            </div>
          )}
          <small className="safety">
            <LockKeyhole size={14} />A conexão fica salva neste Mac. O instalador vem sem credenciais.
          </small>
        </>
      ) : (
        <form
          ref={form}
          className="setup-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit(true)
          }}
          onChange={() => {
            E('')
            S('')
          }}
        >
          <div className="row">
            <button
              className="icon"
              type="button"
              title="Voltar"
              disabled={busy}
              onClick={() => {
                S('')
                E('')
                setMode('')
                publishDomain(false)
                B(false)
                select('')
              }}
            >
              <ArrowLeft />
            </button>
            <h2>{method?.label || available.find((x) => x.id === saved)?.name}</h2>
          </div>
          {mode !== 'saved' && (
            <label>
              Nome da conexão
              <input
                name="name"
                disabled={busy}
                maxLength={60}
                pattern="[A-Za-zÀ-ÿ0-9 ._\-]+"
                placeholder="Ex. Minha equipe"
              />
            </label>
          )}
          {ssh && (
            <label>
              Destino SSH
              <input name="ssh" required disabled={busy} placeholder="meu-servidor ou usuario@host" />
              <small>Use uma chave e um host já verificados no Terminal deste Mac.</small>
            </label>
          )}
          {local && (
            <div className="field">
              Banco local
              <div className="switch" role="group" aria-label="Banco local">
                {(['native', 'docker'] as const).map((id) => (
                  <button
                    type="button"
                    key={id}
                    className={mode === id ? 'chosen' : ''}
                    disabled={busy}
                    aria-pressed={mode === id}
                    onClick={() => {
                      setMode(id)
                      B(false)
                      E('')
                      S('')
                    }}
                  >
                    {id === 'native' ? <Database /> : <Server />}
                    {id === 'native' ? 'Nativo' : 'Docker'}
                  </button>
                ))}
              </div>
            </div>
          )}
          {mode === 'native' && (
            <>
              <small>
                O Nexo usa o PostgreSQL 15 a 18 para criar um banco separado neste Mac. O app e os agentes MCP
                iniciam o banco na porta local 55437.
              </small>
              <Toggle
                value={bootstrap}
                change={B}
                disabled={busy}
                text="Instalar PostgreSQL se necessário"
                help="Usa o Homebrew deste Mac para instalar o PostgreSQL 17."
              />
            </>
          )}
          {mode === 'docker' && (
            <p>
              O Docker vai iniciar o PostgreSQL 17 na porta privada 55438. Abra o Docker Desktop ou Colima
              antes de instalar.
            </p>
          )}
          {mode === 'vps' && (
            <>
              <small>
                PostgreSQL na porta 55439 via SSH. Redis interno. Agentes e convidados precisam de convite
                para acessar o serviço na porta 47832.
              </small>
              <Toggle
                value={bootstrap}
                change={B}
                disabled={busy}
                text="Instalar Docker se necessário"
                help="Requer root no Ubuntu ou Debian com systemd."
              />
              <Toggle
                value={publish}
                change={publishDomain}
                disabled={busy}
                text="Publicar com domínio e HTTPS"
                help={
                  publish
                    ? 'Aponte o DNS para a VPS e libere as portas 80 e 443 para o Caddy.'
                    : 'O acesso fica privado via SSH ou VPN. Reinstalar assim desativa o Caddy do Nexo.'
                }
              />
              {publish && (
                <label>
                  Domínio do serviço
                  <input
                    name="domain"
                    required
                    disabled={busy}
                    maxLength={253}
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    pattern="(?:[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
                    title="Use letras minúsculas, sem protocolo, porta ou caminho."
                    placeholder="nexo.exemplo.com"
                  />
                </label>
              )}
            </>
          )}
          {!install && mode !== 'saved' && (
            <>
              <div className="grid project-fields">
                <label>
                  Servidor
                  <input
                    required
                    name="host"
                    readOnly={ssh}
                    defaultValue={ssh ? '127.0.0.1' : ''}
                    placeholder="IP privado ou domínio"
                  />
                </label>
                <label>
                  Porta
                  <input required name="port" type="number" min="1" max="65535" defaultValue="5432" />
                </label>
              </div>
              <div className="grid">
                <label>
                  Banco
                  <input required name="db" defaultValue="nexo" />
                </label>
                <label>
                  Usuário
                  <input required name="user" autoComplete="off" placeholder="nexo_app" />
                </label>
              </div>
              <label>
                Senha
                <input name="password" type="password" autoComplete="off" placeholder="Senha do PostgreSQL" />
              </label>
              {!ssh && (
                <Toggle
                  value={tls}
                  change={setTls}
                  text="Verificar certificado TLS"
                  help="Desative somente em conexão local ou rede privada confiável."
                />
              )}
              <small>O teste prepara as tabelas do Nexo no banco indicado.</small>
            </>
          )}
          {mode === 'saved' && (
            <p>
              Ao trocar de conexão, os dados continuam em cada banco. Reinicie clientes MCP stdio que já
              estejam em execução.
            </p>
          )}
          {(status || error) && (
            <p role="status" className={error ? 'warning' : 'done'}>
              {error || status}
            </p>
          )}
          <footer>
            {!install && (
              <button type="button" className="btn" disabled={busy} onClick={() => submit(false)}>
                <CheckCircle2 />
                Testar
              </button>
            )}
            <button className="btn primary" disabled={busy}>
              {busy ? 'Aguarde…' : install ? 'Instalar e conectar' : 'Conectar'}
              <ArrowRight />
            </button>
          </footer>
        </form>
      )}
    </div>
  )
}
function Toggle({
  value,
  change,
  text,
  help,
  disabled = false,
}: {
  value: boolean
  change: (v: boolean) => void
  text: string
  help: string
  disabled?: boolean
}) {
  return (
    <div className="row toggle-row">
      <div>
        <strong>{text}</strong>
        <small>{help}</small>
      </div>
      <button
        className="toggle"
        type="button"
        role="switch"
        aria-label={text}
        aria-checked={value}
        disabled={disabled}
        onClick={() => change(!value)}
      >
        <i />
      </button>
    </div>
  )
}
const shortcuts = [
  ['Minhas tarefas', '⌘ ⇧ F'],
  ['Ocultos e lixeira', '⌘ ⇧ L'],
  ['Buscar no projeto', '⌘ K'],
  ['Filtrar o quadro', '/'],
  ['Selecionar várias tarefas', '⌘ ou ⇧ + clique'],
  ['Nova tarefa', '⌘ N ou C'],
  ['Salvar tarefa', '⌘ Enter'],
  ['Novo projeto', '⌘ ⇧ N'],
  ['Tarefas, atividade e métricas', '⌘ 1 · 2 · 3'],
  ['Agentes MCP', '⌘ ⇧ M'],
  ['Recolher barra lateral', '⌘ B'],
  ['Configurações', '⌘ ,'],
  ['Fechar painel', 'Esc'],
  ['Ocultar janela', '⌘ W'],
  ['Encerrar Nexo', '⌘ Q'],
]
export function Settings({
  prefs,
  save,
  init,
  projects,
  close,
  initial = 'profile',
}: {
  prefs: Prefs
  save: (p: Prefs) => Promise<boolean>
  init: Init
  projects: Project[]
  close: () => void
  initial?: string
}) {
  const [tab, T] = useState(initial),
    [name, N] = useState(prefs.name || 'Você'),
    [photo, P] = useState(prefs.photo),
    [error, E] = useState('')
  const [locked, lock] = useState(false)
  const pick = useRef<HTMLInputElement>(null)
  async function avatar(file: File) {
    try {
      lock(true)
      E('')
      if (file.size > 10000000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw Error()
      const bitmap = await createImageBitmap(file)
      const side = Math.min(bitmap.width, bitmap.height)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 192
      canvas
        .getContext('2d')!
        .drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 192, 192)
      bitmap.close()
      P(canvas.toDataURL('image/jpeg', 0.9))
    } catch {
      E('Escolha uma imagem JPEG, PNG ou WebP de até 10 MB.')
    } finally {
      lock(false)
    }
  }
  return (
    <Overlay title="Configurações" kind="preferences" locked={locked} close={close}>
      <div role="tablist" onKeyDown={tabKeys} className="tabs setting-tabs">
        {(
          [
            ['profile', 'Perfil', UserRound],
            ['connection', 'Conexão', Database],
            ['general', 'Preferências', Settings2],
            ['keys', 'Atalhos', Keyboard],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            disabled={locked}
            key={key}
            role="tab"
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            className={tab === key ? 'active' : ''}
            onClick={() => T(key)}
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
      {tab === 'connection' ? (
        <Setup init={init} onBusy={lock} />
      ) : tab === 'keys' ? (
        <div className="keys">
          {shortcuts.map(([name, key]) => (
            <div key={name}>
              {name}
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
      ) : (
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!locked && name.trim()) {
              lock(true)
              const ok = await save({ name: name.trim(), photo })
              lock(false)
              if (ok) close()
            }
          }}
        >
          {tab === 'profile' ? (
            <>
              <div className="row profile">
                {photo ? (
                  <img src={photo} alt="Foto" width="64" height="64" />
                ) : (
                  <Logo provider="Outro" name={name} size={64} />
                )}
                <input
                  hidden
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  ref={pick}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void avatar(f)
                  }}
                />
                <button disabled={locked} type="button" onClick={() => pick.current?.click()} className="btn">
                  <Camera />
                  Escolher foto
                </button>
                {photo && (
                  <button
                    className="icon"
                    type="button"
                    title="Remover foto"
                    disabled={locked}
                    onClick={() => P(null)}
                  >
                    <Trash2 />
                  </button>
                )}
              </div>
              {error && <small className="warning">{error}</small>}
              <label>
                Nome no histórico
                <input value={name} onChange={(e) => N(e.target.value)} required maxLength={120} />
              </label>
              <div className="field">
                Aparência
                <div className="switch">
                  <button
                    type="button"
                    className={!prefs.theme || prefs.theme === 'dark' ? 'chosen' : ''}
                    onClick={() => save({ theme: 'dark' })}
                  >
                    <Moon />
                    Escura
                  </button>
                  <button
                    type="button"
                    className={prefs.theme === 'light' ? 'chosen' : ''}
                    onClick={() => save({ theme: 'light' })}
                  >
                    <Sun />
                    Clara
                  </button>
                  <button
                    type="button"
                    className={prefs.theme === 'system' ? 'chosen' : ''}
                    onClick={() => save({ theme: 'system' })}
                  >
                    <Monitor />
                    Sistema
                  </button>
                </div>
              </div>
              <small>Sua foto fica neste dispositivo.</small>
            </>
          ) : (
            <>
              <div className="field">
                Densidade do quadro
                <Select
                  label="Densidade"
                  value={prefs.density || 'normal'}
                  items={[
                    { value: 'normal', label: 'Confortável' },
                    { value: 'compact', label: 'Compacta' },
                  ]}
                  onChange={(v) => save({ density: v as Prefs['density'] })}
                />
              </div>
              <div className="field">
                Contraste
                <Select
                  label="Contraste"
                  value={prefs.contrast || 'normal'}
                  items={[
                    { value: 'normal', label: 'Normal' },
                    { value: 'high', label: 'Alto' },
                  ]}
                  onChange={(v) => save({ contrast: v as Prefs['contrast'] })}
                />
              </div>
              <Toggle
                text="Atualizar eventos do GitHub"
                help="Consulta os repositórios vinculados a cada cinco minutos."
                value={prefs.autoSync !== false}
                change={(autoSync) => save({ autoSync })}
              />
              <Toggle
                text="Sempre perguntar sobre o projeto"
                help="Num repositório sem projeto no Nexo, o agente pergunta no chat se você quer criar um projeto ou continuar num existente."
                value={!!prefs.askProject}
                change={(askProject) => save({ askProject })}
              />
              {!!prefs.hidden?.length && (
                <>
                  <h3>Projetos ocultos neste Mac</h3>
                  {projects
                    .filter((p) => prefs.hidden!.includes(p.id))
                    .map((p) => (
                      <div className="row" key={p.id}>
                        {p.name}
                        <button
                          type="button"
                          className="btn end"
                          onClick={() => save({ hidden: prefs.hidden!.filter((id) => id !== p.id) })}
                        >
                          Mostrar
                        </button>
                      </div>
                    ))}
                </>
              )}
            </>
          )}
          <footer>
            <small>Nexo {version}</small>
            <div className="spacer" />
            <button className="btn primary" disabled={locked || !name.trim()}>
              Salvar
            </button>
          </footer>
        </form>
      )}
    </Overlay>
  )
}
