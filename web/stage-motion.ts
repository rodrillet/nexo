import { useLayoutEffect, useRef, type RefObject } from 'react'

type Spot = { lane: string; x: number; y: number }

/**
 * Transição FLIP do quadro: quando um cartão troca de etapa, ele desliza da
 * posição antiga até a nova e os vizinhos acompanham. Com "reduzir movimento"
 * ativo, o cartão apenas surge com um esmaecimento curto no destino.
 * `skip` é o cartão que a pessoa acabou de soltar: ele já está sob o ponteiro.
 */
export function useStageMotion(root: RefObject<HTMLElement | null>, skip?: string) {
  const last = useRef(new Map<string, Spot>())
  useLayoutEffect(() => {
    const box = root.current
    if (!box) {
      last.current = new Map()
      return
    }
    const origin = box.getBoundingClientRect()
    const next = new Map<string, Spot>()
    const nodes = new Map<string, HTMLElement>()
    for (const el of box.querySelectorAll<HTMLElement>('[data-card]')) {
      const r = el.getBoundingClientRect()
      const id = el.dataset.card || ''
      nodes.set(id, el)
      next.set(id, {
        lane: el.closest<HTMLElement>('[data-lane]')?.dataset.lane || '',
        x: r.left - origin.left + box.scrollLeft,
        y: r.top - origin.top + box.scrollTop,
      })
    }
    const prev = last.current
    last.current = next
    // Só anima quando algum cartão mudou de etapa; filtro e ordenação ficam imediatos.
    if (![...next].some(([id, s]) => prev.has(id) && prev.get(id)?.lane !== s.lane)) return
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const [id, s] of next) {
      const p = prev.get(id),
        el = nodes.get(id)
      if (!p || !el || id === skip) continue
      const dx = p.x - s.x,
        dy = p.y - s.y,
        crossed = p.lane !== s.lane
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
      if (calm) {
        if (crossed) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
        continue
      }
      // O cartão em trânsito passa por cima das outras colunas e do cabeçalho fixo.
      const slot = el.parentElement,
        lane = el.closest<HTMLElement>('[data-lane]')
      if (crossed && slot && lane) {
        slot.style.zIndex = '3'
        lane.style.zIndex = '4'
      }
      const motion = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      )
      if (crossed && slot && lane)
        motion.onfinish = motion.oncancel = () => {
          slot.style.zIndex = ''
          lane.style.zIndex = ''
        }
    }
  })
}
