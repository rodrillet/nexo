import { useEffect, useState } from 'react'
import type { Health } from '../server/health'
import { call, Overlay, time, type Prefs, type Init } from './ui'
import { Copy as RefreshCw } from './icons'
import { duration } from './management'
import { Copy } from './admin'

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
                ) : health.backup ? (
                  <small>Sem cópia verificada neste banco.</small>
                ) : (
                  <small>
                    Backup não configurado neste banco. Na VPS, use <code>backup.sh configure</code> e{' '}
                    <code>backup.sh schedule HH:MM</code>.
                  </small>
                )}
                {health.backup && !health.backup.lastAttemptOk && (
                  <small className="warning">Última tentativa falhou · {time(health.backup.checkedAt)}</small>
                )}
                {health.backup?.lastAttemptOk && health.backup.stale && (
                  <small className="warning">Nenhuma cópia verificada nas últimas 26 horas.</small>
                )}
              </div>
            </div>
            {health.errors?.map((e) => (
              <small key={e} className="warning">
                Leitura parcial: {e}
              </small>
            ))}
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
