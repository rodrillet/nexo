/**
 * Destino de um deep link `nexo://task/NEX-12`, `nexo://project/NEX` ou `nexo://view/<id>`.
 * O texto vem de fora do app: só o formato exato é aceito, o resto é ignorado.
 */
export type Link = { key: string; number?: number; view?: undefined } | { view: string }

export function parseLink(raw: unknown): Link | undefined {
  if (typeof raw !== 'string' || raw.length > 40) return
  const task = /^task\/([A-Za-z0-9]{2,8})-0*([1-9][0-9]{0,8})$/.exec(raw)
  if (task) return { key: task[1].toUpperCase(), number: Number(task[2]) }
  const project = /^project\/([A-Za-z0-9]{2,8})$/.exec(raw)
  if (project) return { key: project[1].toUpperCase() }
  const view = /^view\/([a-z0-9]{6,16})$/.exec(raw)
  if (view) return { view: view[1] }
}

export const taskLink = (key: string, number: number) => 'task/' + key + '-' + number
export const projectLink = (key: string) => 'project/' + key
export const viewLink = (id: string) => 'view/' + id

/** Aviso nativo com o destino aberto ao clicar na notificação. */
export const nativeNotice = (text: string, link?: string) =>
  JSON.stringify({ text: text.slice(0, 160), link })
