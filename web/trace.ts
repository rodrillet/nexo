import type { GitEvent } from '../server/github-events'
import type { Session } from '../server/types'

/** Um passo do rastro da tarefa no GitHub, com quem trabalhava nela naquele momento. */
export type TraceStep = {
  at: string
  kind: GitEvent['kind']
  state: string | null
  title: string
  ref: string
  url: string
  /** Login do GitHub que aparece no evento. */
  author: string
  /** Agente e app da execução aberta quando o evento aconteceu, se havia uma. */
  agent?: string
  origin?: string
}

// O GitHub registra o merge e o fechamento logo depois de o agente encerrar a execução.
const grace = 5 * 60_000

/**
 * Execução da tarefa que cobre o instante do evento. Sessões sem duração (criar,
 * comentar) não são trabalho e não assinam nada. Sem execução no momento, o evento
 * fica só com o autor do GitHub: nada é atribuído por aproximação.
 */
export function runAt(at: string, sessions: Session[]) {
  const when = Date.parse(at)
  return sessions
    .filter((s) => {
      const from = Date.parse(s.startedAt)
      const to = s.active ? Infinity : Date.parse(s.endedAt ?? s.lastSeenAt)
      return to > from && when >= from && when <= to + grace
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
}

/** Linha do tempo de issue, commits, PRs e mudanças de estado de uma tarefa. */
export function trace(events: GitEvent[], sessions: Session[]): TraceStep[] {
  const steps = events.flatMap((e) => {
    const moments = e.history?.length ? e.history : [{ state: e.state ?? '', at: e.createdAt }]
    return moments.map((m, i) => {
      // O primeiro estado é a criação do item; os seguintes são mudanças dele.
      const at = i === 0 ? e.createdAt : m.at || e.createdAt
      const run = runAt(at, sessions)
      return {
        at,
        kind: e.kind,
        state: m.state || null,
        title: e.title,
        ref: e.ref,
        url: e.url,
        author: e.author,
        agent: run?.agent,
        origin: run ? run.environment || run.client : undefined,
      }
    })
  })
  return steps.sort((a, b) => a.at.localeCompare(b.at))
}
