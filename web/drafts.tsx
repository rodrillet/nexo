import { useEffect, useRef, useState } from 'react'
import type { DraftFields, DraftSource, TaskDraft } from '../server/drafts'
import type { Task } from '../server/types'
import { call, time, type Run } from './ui'
import { Check, History, Trash2 } from './icons'
import { Copy } from './management'
import './drafts.css'

declare global {
  interface Window {
    nexoSaveDraft?: () => Promise<boolean>
  }
}

type Address = { projectId: string; taskId: string | null }
type Entry = Address & { scope: string; draftId: string; revision: string }

// Uma fila por editor. A próxima gravação sempre verifica a revisão da anterior.
// Reusar o mesmo identificador na tentativa seguinte cobre uma resposta perdida.
function draftQueue(address: Address, version: number | null, report: (error: string) => void) {
  let target: Omit<Entry, 'revision'>
  let last: string | null = null
  let pending: (Entry & { fields: DraftFields; previous: string | null }) | undefined
  let latest: DraftFields | undefined
  let writing: Promise<boolean> | undefined
  let timer: number | undefined
  async function drain() {
    try {
      while (pending || latest) {
        if (!pending && latest) {
          pending = { ...target, revision: crypto.randomUUID(), previous: last, fields: latest }
          latest = undefined
        }
        const current = pending!
        await call('draft_save', { ...current, version })
        last = current.revision
        pending = undefined
      }
      report('')
      return true
    } catch (e) {
      report((e as Error).message)
      return false
    }
  }
  async function flush() {
    window.clearTimeout(timer)
    if (!writing && !pending && !latest) return true
    writing ??= drain().finally(() => {
      writing = undefined
    })
    return writing
  }
  return {
    start({ scope, draft }: DraftSource) {
      target = { ...address, scope, draftId: draft?.draftId ?? crypto.randomUUID() }
      last = draft?.revision ?? null
    },
    changed(fields: DraftFields) {
      latest = fields
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, 200)
    },
    flush,
    abandon() {
      window.clearTimeout(timer)
      latest = pending = undefined
    },
    async prepare(fields: DraftFields) {
      if (!last && !pending && !latest) latest = fields
      if (!(await flush()) || !last) return
      return { ...target, revision: last }
    },
  }
}

function Recovery({
  draft,
  stale,
  restore,
  discard,
}: {
  draft: TaskDraft
  stale: boolean
  restore: () => void
  discard: () => void
}) {
  return (
    <>
      <div className="row draft-heading">
        <History size={18} /> Rascunho local <small className="end">{time(draft.savedAt)}</small>
      </div>
      <div className="draft-preview">
        <strong>{draft.fields.title.trim() || 'Sem título'}</strong>
        {draft.fields.description && <p>{draft.fields.description}</p>}
      </div>
      {stale ? (
        <p className="warning">
          A tarefa mudou em outra sessão. Copie o rascunho antes de descartá-lo para manter suas alterações.
        </p>
      ) : (
        <p>Restaure para continuar de onde parou. Fechar esta janela mantém o rascunho neste Mac.</p>
      )}
      <footer>
        <button type="button" className="btn danger" onClick={discard}>
          <Trash2 />
          Descartar rascunho
        </button>
        <div className="spacer" />
        {stale ? (
          <Copy value={JSON.stringify(draft.fields, null, 2)} label="Copiar rascunho" />
        ) : (
          <button type="button" className="btn primary" autoFocus onClick={restore}>
            Restaurar rascunho
          </button>
        )}
      </footer>
    </>
  )
}

export function useDraft(
  address: Address,
  version: number | null,
  initial: DraftFields,
  exit: () => void,
  stale: boolean,
) {
  const [fields, update] = useState(initial)
  const latestFields = useRef(initial)
  const submitting = useRef(false)
  const [source, setSource] = useState<DraftSource>()
  const [ready, setReady] = useState(false)
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const [status, statusText] = useState('')
  const [queue] = useState(() =>
    draftQueue(address, version, (err) => {
      report(err)
      statusText(err ? '' : 'Rascunho salvo neste Mac')
    }),
  )

  // TaskForm é recriado quando muda a chave de projeto ou cartão.
  useEffect(() => {
    let closed = false
    void call<DraftSource>('draft_read', address)
      .then((data) => {
        if (closed) return
        setSource(data)
        if (!data.draft) {
          queue.start(data)
          setReady(true)
        }
      })
      .catch((e) => {
        if (!closed) report(e.message)
      })
    const flush = () => {
      void queue.flush()
    }
    window.nexoSaveDraft = queue.flush
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
    return () => {
      closed = true
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flush)
      if (window.nexoSaveDraft === queue.flush) delete window.nexoSaveDraft
      flush()
    }
  }, [queue])

  function restore() {
    if (!source?.draft) return
    queue.start(source)
    latestFields.current = source.draft.fields
    update(latestFields.current)
    setReady(true)
    statusText('Rascunho restaurado')
  }
  async function discard() {
    if (!source?.draft || busy) return
    lock(true)
    try {
      const { draftId, revision } = source.draft
      await call('draft_discard', { ...address, scope: source.scope, draftId, revision })
      queue.start({ scope: source.scope, draft: null })
      report('')
      setReady(true)
    } catch (e) {
      report((e as Error).message)
    } finally {
      lock(false)
    }
  }
  function set<K extends keyof DraftFields>(key: K) {
    return (value: DraftFields[K]) => {
      // Checklist altera duas propriedades no mesmo evento de teclado.
      const next = { ...latestFields.current, [key]: value }
      latestFields.current = next
      update(next)
      statusText('Salvando rascunho…')
      queue.changed(next)
    }
  }
  async function close() {
    if (busy) return
    if (!ready) return exit()
    lock(true)
    if (await queue.flush()) exit()
    else lock(false)
  }
  async function submit(run: Run, actor: string) {
    if (busy || !ready || stale || submitting.current) return
    submitting.current = true
    lock(true)
    try {
      const ref = await queue.prepare(latestFields.current)
      if (!ref) return
      const result = await run<Task>(
        address.taskId ? 'update_task' : 'create_task',
        { ...ref, actor },
        address.taskId ? 'Tarefa atualizada' : 'Tarefa criada',
      )
      if (result) exit()
    } finally {
      submitting.current = false
      lock(false)
    }
  }
  const gate = !ready && (
    <div className="form" inert={busy}>
      {source?.draft ? (
        <Recovery
          draft={source.draft}
          stale={stale || source.draft.version !== version}
          restore={restore}
          discard={discard}
        />
      ) : (
        !error && <small>Verificando rascunhos…</small>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
    </div>
  )
  const notice =
    error || stale ? (
      <div className="draft-error">
        <p className="warning" role="alert">
          {error || 'A tarefa mudou em outra sessão. Copie seu rascunho antes de reabrir a edição.'}
        </p>
        <div className="row">
          <Copy value={JSON.stringify(fields, null, 2)} label="Copiar rascunho" />
          {error && (
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                queue.abandon()
                exit()
              }}
            >
              Fechar sem salvar
            </button>
          )}
        </div>
      </div>
    ) : (
      status && (
        <small className="row draft-status" role="status">
          {status.startsWith('Salvando') ? null : <Check size={14} />}
          {status}
        </small>
      )
    )
  return { gate, notice, fields, set, busy, close, submit }
}
