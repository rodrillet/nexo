import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { z } from 'zod'
import type { DB } from './connection.js'
import { GithubEvents } from './github-events.js'
import { repoName } from './github.js'

const repositoryId = z.number().int().positive().safe()
const repo = z.string().max(160).regex(repoName).toLowerCase()
const targets = z
  .array(
    z.strictObject({
      projectId: z.uuid(),
      repositoryId,
      repo,
      secret: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  )
  .max(256)
const envelope = z.object({ repository: z.object({ id: repositoryId, full_name: repo }) })
const maxBytes = 4 * 1024 * 1024
const events = new Set([
  'ping',
  'push',
  'pull_request',
  'issues',
  'issue_comment',
  'pull_request_review_comment',
  'pull_request_review',
])

// As credenciais são exclusivas do serviço remoto. Nunca faça uma chamada à API
// nem aceite um projeto a partir do payload ou de parâmetros externos.
export function githubWebhook(db: Pick<DB, 'pool' | 'store'>, config: unknown) {
  const mappings = targets.parse(config)
  const byRepo = new Map(mappings.map((x) => [x.repositoryId, x]))
  if (byRepo.size !== mappings.length || new Set(mappings.map((x) => x.secret)).size !== mappings.length)
    throw Error('Configure um único destino e um segredo exclusivo por repositório.')
  const github = new GithubEvents(db.pool, db.store)
  return async (req: IncomingMessage): Promise<number> => {
    if (!byRepo.size) return 404
    if (req.method !== 'POST') return 405
    if (
      !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '') ||
      req.headers['content-encoding']
    )
      return 415
    const signature = req.headers['x-hub-signature-256']
    if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return 401
    const kind = req.headers['x-github-event']
    const delivery = z.guid().safeParse(req.headers['x-github-delivery'])
    if (typeof kind !== 'string' || !delivery.success) return 400
    if (Number(req.headers['content-length']) > maxBytes) return 413
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > maxBytes) return 413
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    // Autentica antes de interpretar o corpo: sem assinatura válida, nenhum JSON é lido
    // e a resposta é sempre 401, sem revelar o formato esperado.
    const supplied = Buffer.from(signature.slice(7), 'hex')
    const target = mappings.find((x) =>
      timingSafeEqual(createHmac('sha256', x.secret).update(body).digest(), supplied),
    )
    if (!target) return 401
    let raw: unknown
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      return 400
    }
    const payload = envelope.safeParse(raw)
    if (!payload.success) return 400
    if (
      payload.data.repository.id !== target.repositoryId ||
      target.repo !== payload.data.repository.full_name
    )
      return 401
    if (!events.has(kind)) return 204
    try {
      return await github.deliver({
        projectId: target.projectId,
        repo: target.repo,
        kind,
        delivery: delivery.data,
        digest: createHash('sha256').update(kind).update(body).digest('hex'),
        raw,
      })
    } catch (error) {
      if (
        error instanceof z.ZodError ||
        (error instanceof Error && 'status' in error && error.status === 400)
      )
        return 400
      return 503
    }
  }
}
