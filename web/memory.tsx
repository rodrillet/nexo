import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ImportItem, ImportSource, MemoryDetail, MemoryHit, MemoryKind, Project } from '../server/types'
import { Select } from './controls'
import { ClipboardList, Folder, Link2, Pencil, Plus, Search, SquareKanban, Trash2, Undo, X } from './icons'
import { LinesSkeleton, useSlow } from './skeleton'
import { call, date, Empty, fold, Overlay, type Run } from './ui'
import './memory.css'

const kinds: Record<MemoryKind, string> = {
  decision: 'Decisão',
  context: 'Contexto',
  howto: 'Procedimento',
  reference: 'Referência',
}
const kindItems = Object.entries(kinds).map(([value, label]) => ({ value, label }))
const slugOf = (title: string) =>
  fold(title)
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '')

type Props = {
  p: Project
  run: Run
  actor: string
  /** Muda a cada atividade do projeto: outro agente pode ter escrito uma nota. */
  signal?: string
  notify: (text: string, error?: boolean) => void
  openTask: (id: string) => void
}

/** Memória do projeto: as notas que todo agente consulta pelo MCP. */
export function MemoryPage({ p, run, actor, signal, notify, openTask }: Props) {
  const [query, setQuery] = useState(''),
    [kind, setKind] = useState(''),
    [found, setFound] = useState<{ total: number; items: MemoryHit[] }>(),
    [error, setError] = useState(''),
    [slug, setSlug] = useState(''),
    [revision, setRevision] = useState<number>(),
    [memory, setMemory] = useState<MemoryDetail>(),
    [similar, setSimilar] = useState<{ slug: string; title: string }[]>([]),
    [dialog, setDialog] = useState<'new' | 'edit' | 'delete' | 'import' | ''>(''),
    [busy, setBusy] = useState(false)
  const loading = useSlow(!found && !error)

  useEffect(() => {
    let stale = false
    const timer = setTimeout(
      () =>
        call<{ total: number; items: MemoryHit[] }>('search_memories', {
          projectId: p.id,
          query: query.trim(),
          kind: kind || undefined,
          limit: 500,
        })
          .then((result) => {
            if (stale) return
            setFound(result)
            setError('')
          })
          .catch((e: Error) => !stale && setError(e.message)),
      query ? 180 : 0,
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [p.id, query, kind, signal])
  useEffect(() => {
    if (!slug) return setMemory(undefined)
    let stale = false
    call<MemoryDetail>('read_memory', { projectId: p.id, slug, revision })
      .then((result) => !stale && setMemory(result))
      .catch((e: Error) => {
        if (stale) return
        // Apagada por outra pessoa ou agente, ou a rede caiu.
        setSlug('')
        notify(e.message, true)
      })
    return () => {
      stale = true
    }
  }, [p.id, slug, revision, signal])

  function open(next: string) {
    setSimilar([])
    setRevision(undefined)
    setSlug(next)
  }
  async function restore() {
    if (!memory) return
    setBusy(true)
    const { kind, title, summary, body, version } = memory
    const done = await run(
      'write_memory',
      { projectId: p.id, slug, kind, title, summary, body, version, actor },
      'Versão restaurada',
    )
    setBusy(false)
    if (done) setRevision(undefined)
  }
  const filtered = !!(query.trim() || kind)
  const shown = memory?.slug === slug ? memory : undefined

  return (
    <div className="insights page memory">
      <div className="in-filters">
        <label className="in-search">
          <Search size={16} />
          <input
            aria-label="Buscar na memória"
            placeholder="Buscar na memória…"
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
            }}
          />
          {query && (
            <button className="icon tiny" aria-label="Limpar busca" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <Select
          label="Tipo de memória"
          value={kind}
          onChange={setKind}
          items={[{ value: '', label: 'Todos os tipos' }, ...kindItems]}
        />
        <div className="spacer" />
        <button className="btn" disabled={p.locked} onClick={() => setDialog('import')}>
          <Folder size={16} />
          Importar
        </button>
        <button className="btn" disabled={p.locked} onClick={() => setDialog('new')}>
          <Plus size={16} />
          Nova memória
        </button>
      </div>
      {error && (
        <p className="memory-error" role="alert">
          {error}
        </p>
      )}
      {loading && <LinesSkeleton rows={5} />}
      {found && !found.total && !filtered ? (
        <Empty icon={ClipboardList} title="Nenhuma memória ainda">
          <p>Decisões, contexto e procedimentos registrados aqui chegam a todos os agentes do projeto.</p>
        </Empty>
      ) : (
        found && (
          <div className="memory-panes">
            <nav aria-label="Memórias">
              <small role="status">
                {found.total} {found.total === 1 ? 'memória' : 'memórias'}
              </small>
              <ul>
                {found.items.map((m) => (
                  <li key={m.slug}>
                    <button aria-current={m.slug === slug || undefined} onClick={() => open(m.slug)}>
                      <strong>{m.title}</strong>
                      <span>{(query.trim() && m.snippet) || m.summary}</span>
                      <small>
                        {kinds[m.kind]} · {m.author} · {date(m.updatedAt)}
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            {shown ? (
              <article aria-label={shown.title}>
                <header>
                  <h2>{shown.title}</h2>
                  <button
                    className="icon"
                    title="Editar memória"
                    aria-label="Editar memória"
                    disabled={p.locked || !!shown.revision}
                    onClick={() => setDialog('edit')}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon"
                    title="Apagar memória"
                    aria-label="Apagar memória"
                    disabled={p.locked}
                    onClick={() => setDialog('delete')}
                  >
                    <Trash2 size={16} />
                  </button>
                </header>
                <div className="memory-facts">
                  <span>{kinds[shown.kind]}</span>
                  <span>
                    {shown.author}
                    {!shown.revision && ' · ' + date(shown.updatedAt, true)}
                  </span>
                  <code>[[{shown.slug}]]</code>
                  {shown.taskKey && (
                    <button className="btn" onClick={() => openTask(shown.taskId!)}>
                      <SquareKanban size={14} />
                      {shown.taskKey}
                    </button>
                  )}
                </div>
                {shown.revision && (
                  <div className="memory-notice" role="status">
                    <span>Você está vendo a versão {shown.revision}.</span>
                    <button className="btn" onClick={() => setRevision(undefined)}>
                      Voltar à atual
                    </button>
                    <button className="btn" disabled={busy || p.locked} onClick={() => void restore()}>
                      <Undo size={14} />
                      Restaurar esta
                    </button>
                  </div>
                )}
                {similar.length > 0 && (
                  <div className="memory-notice" role="status">
                    <span>Já há notas parecidas. Confira se vale juntar:</span>
                    {similar.map((s) => (
                      <button key={s.slug} className="btn" onClick={() => open(s.slug)}>
                        {s.title}
                      </button>
                    ))}
                  </div>
                )}
                {shown.summary && <p className="memory-summary">{shown.summary}</p>}
                <Body memory={shown} open={open} />
                {shown.backlinks.length > 0 && (
                  <section>
                    <h3>Citada em</h3>
                    <div className="memory-links">
                      {shown.backlinks.map((b) => (
                        <button key={b.slug} className="btn" onClick={() => open(b.slug)}>
                          <Link2 size={14} />
                          {b.title}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {shown.versions.length > 0 && (
                  <details>
                    <summary>Versões anteriores · {shown.versions.length}</summary>
                    <div className="memory-links">
                      {shown.versions.map((v) => (
                        <button
                          key={v.version}
                          className="btn"
                          aria-pressed={shown.revision === v.version}
                          onClick={() => setRevision(v.version)}
                        >
                          Versão {v.version} · {v.author} · {date(v.createdAt)}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </article>
            ) : (
              !slug && (
                <p className="memory-hint">
                  {found.total ? 'Escolha uma memória para ler.' : 'Nada encontrado com estes filtros.'}
                </p>
              )
            )}
          </div>
        )
      )}
      {(dialog === 'new' || (dialog === 'edit' && shown)) && (
        <Editor
          {...{ p, run, actor }}
          memory={dialog === 'edit' ? shown : undefined}
          close={() => setDialog('')}
          saved={(next, near) => {
            setDialog('')
            open(next)
            setSimilar(near)
          }}
        />
      )}
      {dialog === 'import' && <Import {...{ p, actor, notify }} close={() => setDialog('')} />}
      {dialog === 'delete' && shown && (
        <Overlay title="Apagar memória?" close={() => setDialog('')} locked={busy}>
          <div className="form">
            <p>
              <strong>{shown.title}</strong> e as versões anteriores serão apagadas para todos. Não dá para
              desfazer.
            </p>
            <footer>
              <button className="btn" disabled={busy} onClick={() => setDialog('')}>
                Cancelar
              </button>
              <button
                className="btn destructive"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  const done = await run(
                    'delete_memory',
                    { projectId: p.id, slug, version: shown.version, actor, confirm: true },
                    'Memória apagada',
                  )
                  setBusy(false)
                  setDialog('')
                  if (done) open('')
                }}
              >
                <Trash2 size={16} />
                Apagar memória
              </button>
            </footer>
          </div>
        </Overlay>
      )}
    </div>
  )
}

/** Texto da nota com as ligações [[slug]] clicáveis. */
function Body({ memory, open }: { memory: MemoryDetail; open: (slug: string) => void }) {
  const titles = new Map(memory.links.map((l) => [l.slug, l.title]))
  return (
    <div className="memory-body">
      {memory.body.split(/\[\[([a-z0-9-]+)\]\]/).map((part, i) => {
        if (i % 2 === 0) return part
        const title = titles.get(part)
        return title ? (
          <button key={i} title={title} onClick={() => open(part)}>
            {part}
          </button>
        ) : (
          <span key={i} title="Esta nota ainda não existe">
            {part}
          </span>
        )
      })}
    </div>
  )
}

function Editor({
  p,
  run,
  actor,
  memory,
  close,
  saved,
}: Pick<Props, 'p' | 'run' | 'actor'> & {
  memory?: MemoryDetail
  close: () => void
  saved: (slug: string, similar: { slug: string; title: string }[]) => void
}) {
  // A versão é a do momento em que o formulário abriu: uma mudança alheia vira conflito, não perda.
  const [base] = useState(memory)
  const [title, setTitle] = useState(base?.title ?? ''),
    [kind, setKind] = useState<string>(base?.kind ?? 'decision'),
    [summary, setSummary] = useState(base?.summary ?? ''),
    [body, setBody] = useState(base?.body ?? ''),
    [busy, setBusy] = useState(false)
  const slug = base?.slug ?? slugOf(title)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!slug || busy) return
    setBusy(true)
    const result = await run<{ slug: string; similar: { slug: string; title: string }[] }>(
      'write_memory',
      { projectId: p.id, slug, title, kind, summary, body, version: base?.version, actor },
      base ? 'Memória atualizada' : 'Memória registrada',
    )
    setBusy(false)
    if (result) saved(result.slug, result.similar)
  }
  return (
    <Overlay title={base ? 'Editar memória' : 'Nova memória'} close={close} locked={busy}>
      <form className="form" onSubmit={(e) => void submit(e)}>
        <label>
          Título
          <input
            data-focus
            required
            maxLength={120}
            value={title}
            placeholder="O assunto em poucas palavras"
            onChange={(e) => setTitle(e.target.value)}
          />
          {slug && <small>Para citar em outra nota: [[{slug}]]</small>}
        </label>
        <div className="field">
          Tipo
          <Select label="Tipo" value={kind} onChange={setKind} items={kindItems} />
        </div>
        <label>
          Resumo
          <input
            maxLength={200}
            value={summary}
            placeholder="Quando esta nota importa. Os agentes veem esta linha primeiro."
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        <label>
          Texto
          <textarea
            required
            rows={10}
            maxLength={20000}
            value={body}
            placeholder="A decisão e o motivo, o contexto ou os passos"
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <footer>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancelar
          </button>
          <button className="btn primary" disabled={busy || !slug || !body.trim()}>
            Salvar memória
          </button>
        </footer>
      </form>
    </Overlay>
  )
}

const states: Record<ImportItem['state'], string> = {
  new: 'Nova',
  changed: 'Substitui a atual',
  same: 'Já importada',
  blocked: 'Não importa',
}

/** Traz as memórias que o Claude Code guarda neste Mac, com prévia e escolha por arquivo. */
function Import({ p, actor, notify, close }: Pick<Props, 'p' | 'actor' | 'notify'> & { close: () => void }) {
  const [sources, setSources] = useState<ImportSource[]>(),
    [source, setSource] = useState(''),
    [items, setItems] = useState<ImportItem[]>(),
    [chosen, setChosen] = useState<Set<string>>(new Set()),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const latest = useRef('')
  useEffect(() => {
    call<ImportSource[]>('memory_sources', { projectId: p.id })
      .then((list) => {
        setSources(list)
        const first = list.find((s) => s.suggested)
        if (first) void pick(first.id)
      })
      .catch((e: Error) => setError(e.message))
  }, [])
  async function pick(id: string) {
    latest.current = id
    setSource(id)
    setItems(undefined)
    setError('')
    try {
      const list = await call<ImportItem[]>('memory_preview', { projectId: p.id, source: id })
      if (latest.current !== id) return
      setItems(list)
      // Só notas novas e sem sinal de segredo entram marcadas; o resto pede uma decisão.
      setChosen(new Set(list.filter((i) => i.state === 'new' && !i.sensitive).map((i) => i.file)))
    } catch (e) {
      if (latest.current === id) setError((e as Error).message)
    }
  }
  async function submit() {
    setBusy(true)
    setError('')
    try {
      const done = await call<{
        created: number
        updated: number
        failed: { file: string; message: string }[]
      }>('memory_import', { projectId: p.id, source, files: [...chosen], actor })
      const count = done.created + done.updated
      if (count) notify(count + (count === 1 ? ' memória importada' : ' memórias importadas'))
      if (!done.failed.length) return close()
      await pick(source)
      setError(done.failed.map((f) => f.file + ': ' + f.message).join(' '))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Overlay title="Importar memórias" close={close} locked={busy}>
      <div className="form">
        <p>
          Copia para <strong>{p.name}</strong> as notas que o Claude Code guarda neste Mac. Quem tem acesso ao
          projeto poderá lê-las. Os arquivos originais ficam como estão.
        </p>
        {sources && !sources.length && <p>Nenhuma memória do Claude Code encontrada neste Mac.</p>}
        {!!sources?.length && (
          <div className="field">
            Pasta de origem
            <Select
              label="Pasta de origem"
              value={source}
              onChange={(id) => void pick(id)}
              disabled={busy}
              placeholder="Escolha a pasta"
              items={sources.map((s) => ({
                value: s.id,
                label: s.label,
                detail: s.files + (s.files === 1 ? ' nota' : ' notas'),
              }))}
            />
          </div>
        )}
        {items && (
          <ul className="memory-import" aria-label="Notas encontradas">
            {items.map((i) => (
              <li key={i.file}>
                <label>
                  <input
                    type="checkbox"
                    checked={chosen.has(i.file)}
                    disabled={busy || i.state === 'same' || i.state === 'blocked'}
                    onChange={() => {
                      const next = new Set(chosen)
                      if (!next.delete(i.file)) next.add(i.file)
                      setChosen(next)
                    }}
                  />
                  <span>
                    <strong>{i.title}</strong>
                    <small>{i.summary}</small>
                    <small className={i.sensitive || i.problem ? 'memory-warn' : ''}>
                      {kinds[i.kind]} · {states[i.state]}
                      {i.problem && ' · ' + i.problem}
                      {i.sensitive && !i.problem && ' · Pode conter senha ou chave: confira antes'}
                    </small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="memory-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button className="btn" disabled={busy} onClick={close}>
            Cancelar
          </button>
          <button
            className="btn primary"
            disabled={busy || !chosen.size || !items}
            onClick={() => void submit()}
          >
            {chosen.size ? 'Importar ' + chosen.size : 'Importar'}
          </button>
        </footer>
      </div>
    </Overlay>
  )
}
