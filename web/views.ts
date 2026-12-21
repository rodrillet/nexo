import type { Prefs } from './ui'

/** Uma visão guarda filtros e opções de exibição do quadro com um nome. */
export type SavedView = NonNullable<Prefs['saved']>[number]
export type ViewState = Pick<SavedView, 'filter' | 'layout'>

const sorted = (list: string[]) => [...list].sort()
/** Compara o quadro atual com a visão, sem depender da ordem em que os filtros foram marcados. */
export function sameView(a: ViewState, b: ViewState) {
  const flat = ({ filter: f, layout: l }: ViewState) =>
    JSON.stringify([
      sorted(f.priority),
      sorted(f.label),
      sorted(f.special),
      f.scope,
      f.agent,
      l.view,
      l.group,
      l.sort,
      sorted(l.hidden),
      l.done,
      l.empty,
    ])
  return flat(a) === flat(b)
}
/** Visões deste projeto e as que valem para todos, na ordem guardada. */
export const viewsFor = (saved: SavedView[] | undefined, projectId: string) =>
  (saved || []).filter((v) => !v.projectId || v.projectId === projectId)
export const newViewId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('')
/** Move um item para a posição de outro, como no arraste da barra lateral. */
export function reorder<T>(list: T[], from: T, to: T) {
  const next = list.filter((x) => x !== from)
  const at = next.indexOf(to)
  if (at < 0 || !list.includes(from)) return list
  next.splice(list.indexOf(from) < list.indexOf(to) ? at + 1 : at, 0, from)
  return next
}
