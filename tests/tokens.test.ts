import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Lê os blocos de web/tokens.css e confere o contraste de texto sobre cada camada.
const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8')
function block(selector: string) {
  const start = css.indexOf(selector + ' {')
  assert.ok(start >= 0, selector)
  const body = css.slice(start, css.indexOf('\n}', start))
  return Object.fromEntries([...body.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{3,6})\b/g)].map((m) => [m[1], m[2]]))
}
function luminance(hex: string) {
  const full = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const dark = block('.startup')
const light = { ...dark, ...block(".startup[data-theme='light']") }
const themes = {
  escuro: dark,
  claro: light,
  'escuro com contraste alto': { ...dark, ...block(".startup[data-contrast='high']") },
  'claro com contraste alto': { ...light, ...block(".startup[data-contrast='high'][data-theme='light']") },
}
const layers = ['--canvas', '--base', '--side', '--surface', '--card', '--raised', '--hover', '--selected']

test('Texto mantém contraste de 4,5:1 sobre todas as camadas', () => {
  for (const [name, t] of Object.entries(themes))
    for (const text of ['--ink', '--text', '--muted', '--dim'])
      for (const layer of layers) {
        const value = ratio(t[text], t[layer])
        assert.ok(value >= 4.5, `${name}: ${text} sobre ${layer} = ${value.toFixed(2)}`)
      }
})

test('Camadas do tema escuro sobem em degraus visíveis', () => {
  const steps = ['--canvas', '--base', '--surface', '--card', '--raised'].map((k) => luminance(dark[k]))
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] > steps[i - 1] * 1.25, 'degrau ' + i)
})
