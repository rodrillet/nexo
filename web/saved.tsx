import { useRef, useState } from 'react'
import { Bookmark, Ellipsis, ListFilter } from './icons'
import { Pop, titleKey, type Prefs } from './ui'
import { copy } from './controls'
import { viewLink } from './links'
import { reorder, viewsFor, type SavedView } from './views'
import type { Project, Task } from '../server/types'

/** Visões salvas e tarefas favoritas na barra lateral, com reordenação por arraste. */
export function SavedLists({
  p,
  tasks,
  prefs,
  save,
  viewId,
  applyView,
  leaveView,
  openTask,
  notify,
}: {
  p: Project
  tasks: Task[]
  prefs: Prefs
  save: (changes: Prefs) => unknown
  viewId: string
  applyView: (v: SavedView) => void
  leaveView: () => void
  openTask: (t: Task) => void
  notify: (text: string) => void
}) {
  const [renaming, setRenaming] = useState<{ id: string; name: string }>()
  const dragged = useRef('')
  const saved = prefs.saved || []
  const views = viewsFor(saved, p.id)
  const favorites = (prefs.bookmarks || []).flatMap((id) => tasks.find((t) => t.id === id) || [])
  // Arrastar um item sobre outro troca a ordem guardada; o resto da lista não muda.
  const drag = (id: string, drop: (from: string) => void) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      dragged.current = id
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', id)
    },
    onDragOver: (e: React.DragEvent) => {
      if (dragged.current && dragged.current !== id) e.preventDefault()
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const from = dragged.current
      dragged.current = ''
      if (from && from !== id) drop(from)
    },
  })
  const rename = () => {
    if (!renaming) return
    const name = renaming.name.trim().slice(0, 60)
    if (name) void save({ saved: saved.map((v) => (v.id === renaming.id ? { ...v, name } : v)) })
    setRenaming(undefined)
  }
  if (!views.length && !favorites.length) return null
  return (
    <>
      {views.length > 0 && <h4>Visões</h4>}
      {views.map((v) =>
        renaming?.id === v.id ? (
          <input
            key={v.id}
            className="view-rename"
            aria-label="Nome da visão"
            autoFocus
            maxLength={60}
            value={renaming.name}
            onChange={(e) => setRenaming({ id: v.id, name: e.target.value })}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') rename()
              if (e.key === 'Escape') setRenaming(undefined)
            }}
          />
        ) : (
          <div
            key={v.id}
            className="saved-row"
            data-view={v.id}
            {...drag(v.id, (from) => {
              const a = saved.find((x) => x.id === from)
              if (a) void save({ saved: reorder(saved, a, v) })
            })}
          >
            <button
              className={'nav-item ' + (v.id === viewId ? 'current' : '')}
              title={v.projectId ? 'Visão deste projeto' : 'Visão de todos os projetos'}
              onClick={() => applyView(v)}
            >
              <ListFilter />
              <span>{v.name}</span>
            </button>
            <Pop button={<Ellipsis />} title={'Opções da visão ' + v.name} className="icon tiny">
              <button
                className="option"
                role="menuitem"
                onClick={() => setRenaming({ id: v.id, name: v.name })}
              >
                Renomear
              </button>
              <button
                className="option"
                role="menuitem"
                onClick={() =>
                  void save({
                    saved: saved.map((x) =>
                      x.id === v.id ? { ...x, projectId: x.projectId ? undefined : p.id } : x,
                    ),
                  })
                }
              >
                {v.projectId ? 'Valer para todos os projetos' : 'Valer só neste projeto'}
              </button>
              <button
                className="option"
                role="menuitem"
                onClick={() => void copy('nexo://' + viewLink(v.id)).then(() => notify('Link copiado'))}
              >
                Copiar link
              </button>
              <button
                className="option danger"
                role="menuitem"
                onClick={() => {
                  if (v.id === viewId) leaveView()
                  void save({ saved: saved.filter((x) => x.id !== v.id) })
                }}
              >
                Excluir visão
              </button>
            </Pop>
          </div>
        ),
      )}
      {favorites.length > 0 && <h4>Favoritos</h4>}
      {favorites.map((t) => (
        <button
          key={t.id}
          className="nav-item favorite"
          data-favorite={t.id}
          title={t.title}
          onClick={() => openTask(t)}
          {...drag(t.id, (from) => void save({ bookmarks: reorder(prefs.bookmarks || [], from, t.id) }))}
        >
          <Bookmark />
          <span>
            {titleKey(p, t)} · {t.title}
          </span>
        </button>
      ))}
    </>
  )
}
