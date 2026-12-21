import { useEffect, useState } from 'react'

/** Só vira verdadeiro se a espera passar do limite: carga rápida não pisca esqueleto. */
export function useSlow(active: boolean, ms = 300) {
  const [slow, set] = useState(false)
  useEffect(() => {
    if (!active) return set(false)
    const id = setTimeout(() => set(true), ms)
    return () => clearTimeout(id)
  }, [active, ms])
  return slow
}
const lanes = [3, 2, 2, 1]
/** Forma do quadro enquanto o projeto carrega: mesmas colunas e cartões, sem conteúdo. */
export function BoardSkeleton() {
  return (
    <div className="sk-board" role="status" aria-label="Carregando o quadro">
      <div className="sk sk-bar" />
      <div className="sk-lanes">
        {lanes.map((cards, i) => (
          <div className="sk-lane" key={i}>
            <div className="sk sk-head" />
            {Array.from({ length: cards }, (_, j) => (
              <div className="sk-card" key={j}>
                <div className="sk sk-line short" />
                <div className="sk sk-line" />
                <div className="sk sk-line mid" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
/** Linhas de lista ou de histórico enquanto a página do detalhe carrega. */
export function LinesSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="sk-lines" role="status" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) => (
        <div className="sk-row" key={i}>
          <div className="sk sk-dot" />
          <div>
            <div className="sk sk-line mid" />
            <div className="sk sk-line" />
          </div>
        </div>
      ))}
    </div>
  )
}
