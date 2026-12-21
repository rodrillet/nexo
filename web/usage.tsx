import type { ReactNode } from 'react'
import type { Session } from '../server/types'

type Count = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number | null
}

const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })
const exact = new Intl.NumberFormat('pt-BR')
export const tokens = (n: number) => compact.format(n)
/** Custo estimado em dólares; centavos de sobra só quando o valor é pequeno. */
export const usd = (n: number | null) =>
  n === null
    ? 'sem preço'
    : 'US$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })
export const total = (u: Count) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens
export const breakdown = (u: Count) =>
  `Entrada ${exact.format(u.inputTokens)} · saída ${exact.format(u.outputTokens)} · leitura de cache ${exact.format(u.cacheReadTokens)} · escrita de cache ${exact.format(u.cacheWriteTokens)}`
export const estimate =
  'Custo estimado pela tabela pública da API. Em plano por assinatura, não é o valor cobrado.'

/** Soma o uso informado pelas sessões; null quando nenhuma informou. */
export function sum(rows: Session[]): Count | null {
  const used = rows.flatMap((s) => (s.usage ? [s.usage] : []))
  if (!used.length) return null
  const add = (pick: (u: Count) => number) => used.reduce((n, u) => n + pick(u), 0)
  const priced = used.filter((u) => u.costUsd !== null)
  return {
    inputTokens: add((u) => u.inputTokens),
    outputTokens: add((u) => u.outputTokens),
    cacheReadTokens: add((u) => u.cacheReadTokens),
    cacheWriteTokens: add((u) => u.cacheWriteTokens),
    costUsd: priced.length ? priced.reduce((n, u) => n + u.costUsd!, 0) : null,
  }
}

export function UsageLine({ usage, children }: { usage: Count; children?: ReactNode }) {
  return (
    <div className="row usage-line" title={breakdown(usage) + '\n' + estimate}>
      {children}
      <span>{tokens(total(usage))} tokens</span>
      <small>
        saída {tokens(usage.outputTokens)} · cache {tokens(usage.cacheReadTokens + usage.cacheWriteTokens)}
      </small>
      <strong className="end">{usd(usage.costUsd)}</strong>
    </div>
  )
}
