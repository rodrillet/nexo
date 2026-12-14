import { useEffect, useState, useRef } from 'react'
import type { StorageReport, StorageItem } from '../server/storage'
import type { Project } from '../server/types'
import { native, Select } from './controls'
import { call, Overlay, time, Logo, tabKeys } from './ui'
import {
  HardDrive,
  GitBranch,
  Folder,
  RefreshCw,
  Shield,
  Plus,
  Trash2,
  Settings2,
  Inbox,
  Box,
  LockKeyhole,
} from './icons'
import { Copy } from './admin'
import './storage.css'

function size(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)))
  return (
    (bytes / 1024 ** unit).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KB', 'MB', 'GB', 'TB'][unit]
  )
}
const groups = [
  ['worktree', 'Worktrees', GitBranch],
  ['cache', 'Caches', Box],
  ['suggested', 'Sugestões', Inbox],
] as const
export function StoragePanel({
  p,
  close,
  desktop,
  signal,
}: {
  signal?: string
  p: Project
  close: () => void
  desktop: boolean
}) {
  const [data, setData] = useState<StorageReport>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [path, setPath] = useState('')
  const [minutes, setMinutes] = useState('10')
  const [tab, setTab] = useState('worktree')
  const [mode, setMode] = useState('')
  const [branch, setBranch] = useState('')
  const [confirm, setConfirm] = useState<StorageReport['preview']>()
  const items = data?.items || []
  const visible = (key: string) => items.filter((x) => (key === 'suggested' ? x.suggestion : x.kind === key))
  const total = (list: StorageItem[]) => list.reduce((n, x) => n + x.bytes, 0)
  const occupied = total(items),
    available = total(items.filter((x) => !x.reason && !x.main && !x.keep))
  const candidate = items.find((x) => x.id === confirm?.id)
  const setup = mode === 'settings' || !data?.root
  async function exec(op: string, extra: object = {}, msg = '') {
    setBusy(op)
    setError('')
    setStatus('')
    try {
      const report = await call<StorageReport>('storage_' + op, { projectId: p.id, ...extra })
      setData(report)
      setConfirm(report.preview)
      setMinutes(String(report.cacheMinutes))
      setPath(report.root || '')
      setMode('')
      setBranch('')
      setStatus(msg)
    } catch (e) {
      setConfirm(undefined)
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    void exec('inventory')
    function picked(ev: Event) {
      setPath((ev as CustomEvent<string>).detail)
    }
    window.addEventListener('nexo-folder', picked)
    return () => window.removeEventListener('nexo-folder', picked)
  }, [p.id])
  const last = useRef(signal)
  useEffect(() => {
    if (last.current === signal || mode || busy || confirm || !data?.root) return
    last.current = signal
    void exec('inventory')
  }, [signal, mode, busy, confirm, data?.root])
  if (!data && !error)
    return (
      <Overlay title={'Espaço no Mac · ' + p.name} kind="disk-panel" close={close}>
        <div className="form">
          <small role="status">Verificando o repositório…</small>
        </div>
      </Overlay>
    )
  const blocked = !!busy || p.locked
  const settings = () => {
    setMinutes(String(data?.cacheMinutes ?? 10))
    setPath(data?.root || '')
    setError('')
    setMode('settings')
  }
  return (
    <Overlay title={'Espaço no Mac · ' + p.name} kind="disk-panel" locked={!!busy} close={close}>
      <div className="form disk">
        {p.locked && <p className="warning">Projeto bloqueado para alterações.</p>}
        {setup ? (
          <>
            <div className="disk-intro">
              <HardDrive size={32} />
              <div>
                <h3>Repositório local</h3>
                <p>
                  Escolha a pasta principal do Git. O Nexo mede as worktrees e os caches deste projeto. O
                  caminho fica neste Mac.
                </p>
              </div>
            </div>
            <label>
              Pasta do projeto
              <div className="row">
                <input
                  aria-label="Caminho do repositório"
                  placeholder="Caminho absoluto da pasta"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
                {desktop && (
                  <button className="btn" onClick={() => native('nexoFolder', 'pick')}>
                    <Folder />
                    Escolher…
                  </button>
                )}
              </div>
            </label>
            <div className="field">
              Reutilizar inventário por
              <Select
                label="Validade do inventário"
                value={minutes}
                onChange={setMinutes}
                items={[...new Set(['0', '5', '10', '30', '60', '1440', minutes])].map((v) => ({
                  value: v,
                  label: v === '0' ? 'Verificar sempre' : v === '1440' ? '24 horas' : v + ' min',
                }))}
              />
            </div>
            <small>
              Clientes MCP pessoais podem consultar o inventário, criar worktrees e sugerir limpezas. Toda
              remoção exige sua confirmação aqui. O Nexo confere os arquivos novamente antes de agir.
            </small>
            <footer className="row">
              {data?.root && (
                <>
                  <button
                    className="btn danger"
                    disabled={blocked}
                    onClick={() =>
                      void exec(
                        'configure',
                        { root: null },
                        'Pasta desvinculada. Os arquivos foram mantidos.',
                      )
                    }
                  >
                    Desvincular pasta
                  </button>
                  <button className="btn end" onClick={() => setMode('')}>
                    Cancelar
                  </button>
                </>
              )}
              <button
                className="btn primary"
                disabled={blocked || !path.trim()}
                onClick={() => void exec('configure', { root: path.trim(), cacheMinutes: Number(minutes) })}
              >
                {data?.root ? 'Salvar e verificar' : 'Analisar pasta'}
              </button>
            </footer>
          </>
        ) : (
          <>
            <div className="row disk-path">
              <Folder size={16} />
              <code title={data.root || ''}>{data.root}</code>
              <button
                className="icon end"
                disabled={!!busy}
                title="Configurar pasta e validade do inventário"
                onClick={settings}
              >
                <Settings2 />
              </button>
              <button
                className="icon"
                disabled={!!busy}
                title="Verificar o disco agora"
                aria-label="Atualizar inventário"
                onClick={() => void exec('inventory', { refresh: true })}
              >
                <RefreshCw />
              </button>
            </div>
            <div className="disk-stats">
              <div>
                <small>Uso estimado</small>
                <strong>{size(occupied)}</strong>
              </div>
              <div>
                <small>Disponível para limpeza</small>
                <strong>{size(available)}</strong>
              </div>
              <div className="disk-bar">
                {groups.slice(0, 2).map(([k]) => (
                  <i key={k} style={{ width: (100 * total(visible(k))) / (occupied || 1) + '%' }} />
                ))}
              </div>
              <div className="disk-caption">
                {groups.slice(0, 2).map(([k, label]) => (
                  <span key={k}>
                    {label} · {size(total(visible(k)))}
                  </span>
                ))}
                <small className="end">
                  {data.scannedAt && time(data.scannedAt)}
                  {data.cached ? ' · Em cache' : ''}
                </small>
              </div>
            </div>
            <div role="tablist" onKeyDown={tabKeys} className="tabs">
              {groups.map(([k, label, Icon]) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={tab === k}
                  tabIndex={tab === k ? 0 : -1}
                  className={tab === k ? 'active' : ''}
                  onClick={() => {
                    setTab(k)
                    setMode('')
                    setError('')
                    setStatus('')
                  }}
                >
                  <Icon />
                  {label} <small>{visible(k).length}</small>
                </button>
              ))}
            </div>
            {tab === 'worktree' &&
              (mode === 'new' ? (
                <form
                  className="disk-new"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (!blocked) void exec('create', { branch }, 'Worktree criada a partir do HEAD atual.')
                  }}
                >
                  <label>
                    Nova branch
                    <input
                      autoFocus
                      value={branch}
                      maxLength={80}
                      placeholder="feature/ajuste-do-quadro"
                      onChange={(e) => setBranch(e.target.value)}
                    />
                  </label>
                  <div className="row">
                    <small>Em ~/.codex/worktrees/</small>
                    <button className="btn end" type="button" onClick={() => setMode('')}>
                      Cancelar
                    </button>
                    <button
                      className="btn primary"
                      disabled={blocked || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/.test(branch.trim())}
                    >
                      Criar worktree
                    </button>
                  </div>
                </form>
              ) : (
                <div className="row">
                  <small>Cada worktree mantém uma cópia de trabalho independente.</small>
                  <button className="btn end" disabled={blocked} onClick={() => setMode('new')}>
                    <Plus />
                    Nova worktree
                  </button>
                </div>
              ))}
            {tab === 'cache' && (
              <small>
                Os caches vão para a Lixeira do Mac. O espaço só é liberado quando você a esvazia.
              </small>
            )}
            <div className="disk-items">
              {visible(tab).map((x) => {
                const Icon = x.kind === 'cache' ? Box : GitBranch
                return (
                  <section key={x.id}>
                    <Icon size={17} />
                    <div className="disk-label">
                      <strong>{x.name}</strong>
                      <small title={x.path}>{x.path}</small>
                      <div className="disk-state">
                        {(x.keep || x.reason) && <LockKeyhole size={12} />}{' '}
                        {x.keep ? 'Protegido por você' : x.reason || 'Pode ser removido'}
                        {x.modifiedAt && ' · ' + time(x.modifiedAt)}
                      </div>
                    </div>
                    <div className="disk-tools">
                      <code>{size(x.bytes)}</code>
                      {!x.main && (
                        <>
                          <button
                            className={'icon ' + (x.keep ? 'protected' : '')}
                            title={x.keep ? 'Retirar proteção' : 'Proteger contra limpeza'}
                            aria-pressed={x.keep}
                            disabled={blocked}
                            onClick={() => void exec('mark', { id: x.id, keep: !x.keep })}
                          >
                            <Shield />
                          </button>
                          <button
                            className="icon danger"
                            aria-label={'Revisar limpeza de ' + x.name}
                            title={x.reason || 'Ver prévia da limpeza'}
                            disabled={blocked || x.keep || !!x.reason}
                            onClick={() => void exec('preview', { id: x.id })}
                          >
                            <Trash2 />
                          </button>
                        </>
                      )}
                    </div>
                    {x.suggestion && (
                      <div className="disk-suggestion">
                        <Logo name={x.suggestion.agent} size={18} />
                        <div>
                          <strong>{x.suggestion.agent}</strong> · {time(x.suggestion.at)}
                          <p>{x.suggestion.reason}</p>
                        </div>
                      </div>
                    )}
                  </section>
                )
              })}
              {!visible(tab).length && (
                <div className="disk-empty">
                  <Inbox size={26} />
                  <h3>{tab === 'suggested' ? 'Sem sugestões de limpeza' : 'Nenhum item encontrado'}</h3>
                  <small>
                    {tab === 'suggested'
                      ? 'Ao terminar, o agente pode indicar o que já pode sair pelo MCP.'
                      : 'Atualize o inventário depois de gerar arquivos no projeto.'}
                  </small>
                </div>
              )}
            </div>
            {tab === 'worktree' && <Copy value={data.root || ''} label="Copiar caminho do repositório" />}
          </>
        )}
        {busy && <small role="status">Verificando o repositório…</small>}
        {status && <p role="status">{status}</p>}
        {error && (
          <div className="row">
            <p role="alert" className="warning">
              {error}
            </p>
            {!data && (
              <button className="btn" onClick={() => void exec('inventory', { refresh: true })}>
                Tentar de novo
              </button>
            )}
          </div>
        )}
      </div>
      {candidate && confirm && (
        <Overlay
          title={candidate.kind === 'cache' ? 'Mover cache para a Lixeira?' : 'Remover worktree?'}
          locked={!!busy}
          close={() => setConfirm(undefined)}
        >
          <div className="form">
            <strong>
              {candidate.name} · {size(confirm.bytes)}
            </strong>
            <code className="disk-full">{candidate.path}</code>
            <p>
              {candidate.kind === 'cache'
                ? 'O cache será recriado quando necessário. Esvazie a Lixeira do Mac para liberar espaço.'
                : 'A pasta de trabalho será removida pelo Git. A branch e seus commits serão mantidos.'}
            </p>
            <footer>
              <button className="btn" data-focus disabled={!!busy} onClick={() => setConfirm(undefined)}>
                Cancelar
              </button>
              <button
                className="btn destructive"
                disabled={blocked}
                onClick={() =>
                  void exec(
                    'clean',
                    { id: candidate.id, token: confirm.token, confirm: true },
                    candidate.kind === 'cache'
                      ? 'Cache movido para a Lixeira.'
                      : 'Worktree removida. Branch preservada.',
                  )
                }
              >
                <Trash2 />
                {candidate.kind === 'cache' ? 'Mover cache para a Lixeira' : 'Remover worktree'}
              </button>
            </footer>
          </div>
        </Overlay>
      )}
    </Overlay>
  )
}
