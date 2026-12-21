/**
 * Tokens e custo de uma sessão. O custo é uma estimativa pela tabela pública de
 * preços da API da Anthropic (USD por milhão de tokens), conferida em 21/12/2026 em
 * https://platform.claude.com/docs/en/about-claude/pricing. Não inclui lote, modo
 * rápido nem residência de dados, e não é o valor cobrado em planos por assinatura.
 */
/** De onde o uso foi lido: o registro local que o cliente grava da conversa. */
export const usageSources = ['claude-code-transcript', 'codex-rollout'] as const
export type ModelUsage = {
  model: string
  /** Pedidos com mais de 100 mil tokens de entrada, que o Haiku 5.5 cobra à parte. */
  longContext?: boolean
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** Escrita de cache, somando 5 minutos e 1 hora. */
  cacheWriteTokens: number
  /** Parte de cacheWriteTokens gravada por 1 hora, que custa mais. */
  cacheWrite1hTokens?: number
}
export type SessionUsage = {
  source: (typeof usageSources)[number]
  recordedAt: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Soma dos modelos com preço conhecido; null quando nenhum tem. */
  costUsd: number | null
  models: (ModelUsage & { costUsd: number | null })[]
}

/** Soma do uso informado nas execuções de uma tarefa. */
export type UsageTotal = Pick<
  SessionUsage,
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'costUsd'
> & { sessions: number }

// [entrada, saída, fator da leitura de cache sobre a entrada]
type Price = [input: number, output: number, cacheRead: number]
const prices: Record<string, Price> = {
  'fable-5.2': [8, 40, 0.025],
  'fable-5.1': [10, 50, 0.025],
  'fable-5': [10, 50, 0.1],
  'opus-5.5': [4, 20, 0.05],
  'opus-5': [5, 25, 0.1],
  'opus-4.8': [5, 25, 0.1],
  'opus-4.7': [5, 25, 0.1],
  'opus-4.6': [5, 25, 0.1],
  'opus-4.5': [5, 25, 0.1],
  'opus-4.1': [15, 75, 0.1],
  'opus-4': [15, 75, 0.1],
  'sonnet-5.5': [2, 10, 0.05],
  'sonnet-5': [2, 10, 0.1],
  'sonnet-4.6': [3, 15, 0.1],
  'sonnet-4.5': [3, 15, 0.1],
  'sonnet-4': [3, 15, 0.1],
  'haiku-5.5': [0.1, 0.5, 0.1],
  'haiku-5.5-long': [0.5, 2.5, 0.1],
  'haiku-4.5': [1, 5, 0.1],
}

/** Preço do modelo pelo ID da API, como claude-opus-4-7 ou claude-haiku-4-5-20251001. */
function priceFor(model: string, longContext?: boolean) {
  const id = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d)(?:-(\d))?(?:-\d{8})?(?:\[.*\])?$/.exec(model)
  if (!id) return undefined
  // Mythos e Fable são o mesmo modelo, com o mesmo preço.
  const key = (id[1] === 'mythos' ? 'fable' : id[1]) + '-' + id[2] + (id[3] ? '.' + id[3] : '')
  return (longContext && prices[key + '-long']) || prices[key]
}

/** Custo estimado em dólares, ou null para modelo sem preço na tabela. */
export function cost(u: ModelUsage) {
  const price = priceFor(u.model, u.longContext)
  if (!price) return null
  const [input, output, read] = price
  const hour = Math.min(u.cacheWrite1hTokens ?? 0, u.cacheWriteTokens)
  const usd =
    (u.inputTokens * input +
      u.outputTokens * output +
      u.cacheReadTokens * input * read +
      (u.cacheWriteTokens - hour) * input * 1.25 +
      hour * input * 2) /
    1e6
  return Math.round(usd * 1e6) / 1e6
}

export function summarize(models: ModelUsage[], source: SessionUsage['source'], now = new Date()) {
  const priced = models.map((m) => ({ ...m, costUsd: cost(m) }))
  const sum = (pick: (m: ModelUsage) => number) => priced.reduce((total, m) => total + pick(m), 0)
  const known = priced.filter((m) => m.costUsd !== null)
  return {
    source,
    recordedAt: now.toISOString(),
    inputTokens: sum((m) => m.inputTokens),
    outputTokens: sum((m) => m.outputTokens),
    cacheReadTokens: sum((m) => m.cacheReadTokens),
    cacheWriteTokens: sum((m) => m.cacheWriteTokens),
    costUsd: known.length ? Math.round(known.reduce((total, m) => total + m.costUsd!, 0) * 1e6) / 1e6 : null,
    models: priced,
  } satisfies SessionUsage
}

/** Uso de uma resposta do modelo, com a hora em que ela terminou. */
export type Turn = ModelUsage & { at: number }

/**
 * Lê as linhas do transcript do Claude Code (JSONL). Cada resposta aparece em várias
 * linhas, uma por bloco de conteúdo, todas com o mesmo `message.id` e o mesmo `usage`:
 * conta uma vez. Linhas que não são respostas do modelo são ignoradas.
 */
export function claudeTurns(lines: Iterable<string>) {
  const turns = new Map<string, Turn>()
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  for (const line of lines) {
    if (!line.includes('"usage"')) continue
    let entry: {
      type?: unknown
      timestamp?: unknown
      message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> }
    }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const { id, model, usage } = entry?.message ?? {}
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
    if (entry.type !== 'assistant' || !usage || typeof id !== 'string' || Number.isNaN(at)) continue
    if (typeof model !== 'string' || !/^[\w.[\]:-]{1,120}$/.test(model) || model.startsWith('<')) continue
    const split = usage.cache_creation as Record<string, unknown> | undefined
    const hour = count(split?.ephemeral_1h_input_tokens)
    const write = Math.max(count(usage.cache_creation_input_tokens), hour)
    const input = count(usage.input_tokens)
    const read = count(usage.cache_read_input_tokens)
    turns.set(id, {
      at,
      model,
      longContext: /^claude-haiku-5-5/.test(model) && input + read + write > 100_000,
      inputTokens: input,
      outputTokens: count(usage.output_tokens),
      cacheReadTokens: read,
      cacheWriteTokens: write,
      cacheWrite1hTokens: hour,
    })
  }
  return [...turns.values()]
}

/**
 * Lê o registro do Codex (rollout JSONL). Cada resposta gera um evento `token_count`
 * com o uso dela em `last_token_usage` e o acumulado em `total_token_usage`; o
 * modelo vem do `turn_context` anterior. O evento se repete quando só os limites
 * mudam: sem avanço no acumulado, não conta de novo. A entrada do Codex inclui a
 * parte lida do cache, que aqui vai separada. Sem tabela de preços, o custo fica nulo.
 */
export function codexTurns(lines: Iterable<string>) {
  const turns: Turn[] = []
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
  let model = ''
  let seen = -1
  for (const line of lines) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue
    let entry: { type?: unknown; timestamp?: unknown; payload?: Record<string, unknown> }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const payload = entry?.payload
    if (!payload || typeof payload !== 'object') continue
    if (entry.type === 'turn_context') {
      if (typeof payload.model === 'string' && /^[\w.[\]:-]{1,120}$/.test(payload.model))
        model = payload.model
      continue
    }
    const info = payload.info as Record<string, Record<string, unknown> | undefined> | undefined
    const last = info?.last_token_usage
    const total = count(info?.total_token_usage?.total_tokens)
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
    if (entry.type !== 'event_msg' || payload.type !== 'token_count' || !last || !model) continue
    if (Number.isNaN(at) || total <= seen) continue
    seen = total
    const read = count(last.cached_input_tokens)
    turns.push({
      at,
      model,
      inputTokens: Math.max(0, count(last.input_tokens) - read),
      outputTokens: count(last.output_tokens),
      cacheReadTokens: read,
      cacheWriteTokens: count(last.cache_write_input_tokens),
    })
  }
  return turns
}

/** Respostas de um registro de conversa, pelo formato do cliente que o gravou. */
export function turnsOf(path: string, lines: Iterable<string>) {
  const codex = /(^|\/)rollout-[^/]*\.jsonl$/.test(path)
  return {
    source: (codex ? 'codex-rollout' : 'claude-code-transcript') as SessionUsage['source'],
    turns: codex ? codexTurns(lines) : claudeTurns(lines),
  }
}

/**
 * Reparte as respostas pelas execuções da conversa: cada uma vai para a execução
 * aberta naquele momento (a mais recente, se houver mais de uma). O que foi gasto
 * fora de uma tarefa do Nexo não entra em nenhuma.
 */
export function bySession<S extends { startedAt: string; endedAt: string | null }>(
  sessions: S[],
  turns: Turn[],
) {
  const windows = sessions
    .map((s) => ({ s, from: Date.parse(s.startedAt), to: s.endedAt ? Date.parse(s.endedAt) : Infinity }))
    .sort((a, b) => b.from - a.from)
  const out = new Map<S, Turn[]>()
  for (const turn of turns) {
    const owner = windows.find((w) => turn.at >= w.from && turn.at <= w.to)?.s
    if (owner) out.set(owner, [...(out.get(owner) ?? []), turn])
  }
  return out
}

/** Soma as respostas por modelo, separando os pedidos de contexto longo. */
export function byModel(turns: Turn[]) {
  const models = new Map<string, ModelUsage>()
  for (const t of turns) {
    const key = t.model + (t.longContext ? ' long' : '')
    const m = models.get(key) ?? {
      model: t.model,
      ...(t.longContext && { longContext: true }),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0,
    }
    m.inputTokens += t.inputTokens
    m.outputTokens += t.outputTokens
    m.cacheReadTokens += t.cacheReadTokens
    m.cacheWriteTokens += t.cacheWriteTokens
    m.cacheWrite1hTokens = (m.cacheWrite1hTokens ?? 0) + (t.cacheWrite1hTokens ?? 0)
    models.set(key, m)
  }
  return [...models.values()]
}
