import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { fail } from './management.js'
import type { Store } from './store.js'
import { bodyLength, hasCredential } from './store/memories.js'
import { uuid, parse } from './store-schemas.js'
import type { ImportItem, ImportSource, Memory, MemoryKind } from './types.js'

/**
 * Importação das memórias que o Claude Code guarda neste Mac, uma pasta por diretório de
 * trabalho. Só o app chama: agentes não recebem leitura de arquivos locais por aqui.
 */
const root = () => join(homedir(), '.claude', 'projects')
const index = 'MEMORY.md'
const maxFile = 256 * 1024

function notes(source: string) {
  const folder = join(root(), source, 'memory')
  try {
    // Links simbólicos ficam de fora: a leitura não sai da pasta escolhida.
    if (!lstatSync(folder).isDirectory()) return []
    return readdirSync(folder, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.md') && f.name !== index)
      .map((f) => f.name)
      .sort()
  } catch {
    return []
  }
}

/** O Claude troca tudo que não é letra ou dígito do caminho por hífen. */
const encoded = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-')

function sources(repo: string | null): ImportSource[] {
  let folders: string[] = []
  try {
    folders = readdirSync(root(), { withFileTypes: true })
      .filter((f) => f.isDirectory())
      .map((f) => f.name)
  } catch {
    /* Sem Claude Code neste Mac. */
  }
  const prefix = encoded(homedir()) + '-'
  const name = repo && encoded(repo.split('/')[1]).toLowerCase()
  return folders
    .map((id) => ({
      id,
      label: id.startsWith(prefix) ? id.slice(prefix.length) : id,
      files: notes(id).length,
      suggested: !!name && id.toLowerCase().endsWith('-' + name),
    }))
    .filter((s) => s.files)
    .sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.label.localeCompare(b.label))
}

const slugOf = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '')
const clip = (text: string, max: number) => {
  const flat = text.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat
}
// `|` e `>` abrem um bloco YAML em várias linhas, que o Claude não usa nestes campos.
const unquote = (text: string) =>
  /^[|>][-+]?$/.test(text.trim()) ? '' : text.trim().replace(/^(["'])(.*)\1$/, '$2')

const kinds: Record<string, MemoryKind> = {
  user: 'context',
  project: 'context',
  feedback: 'howto',
  reference: 'reference',
}

/** Interpreta uma nota do Claude: cabeçalho com name, description e type; o resto é o texto. */
export function parseNote(file: string, text: string, titles: Map<string, string>) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const field = (name: string) =>
    unquote(new RegExp(`^[ \\t]*${name}:[ \\t]*(.+)$`, 'm').exec(head?.[1] ?? '')?.[1] ?? '')
  const body = text.slice(head?.[0].length ?? 0).trim()
  const name = field('name') || file.replace(/\.md$/, '')
  const heading = /^#{1,3}[ \t]+(.+)$/m.exec(body)?.[1]
  return {
    slug: slugOf(name),
    title: clip(titles.get(file) || heading || name.replaceAll('-', ' '), 120),
    summary: clip(field('description'), 200),
    kind: kinds[field('type')] ?? ('context' as const),
    body,
  }
}

/** Rótulos que costumam vir com um segredo. Não bloqueia: pede que a pessoa confira. */
const sensitive =
  /\b(?:senha|password|passwd|token|secret|segredo|api[ _-]?key|chave)\b[^\n]{0,12}[:=]\s*\S{6,}/i

function load(source: string) {
  const files = notes(source)
  const folder = join(root(), source, 'memory')
  const titles = new Map<string, string>()
  try {
    if (lstatSync(join(folder, index)).isFile())
      for (const [, title, file] of readFileSync(join(folder, index), 'utf8').matchAll(
        /^[ \t]*[-*][ \t]+\[([^\]]+)\]\(([^)]+\.md)\)/gm,
      ))
        titles.set(file, title)
  } catch {
    /* O índice é opcional. */
  }
  return files.map((file) => {
    const path = join(folder, file)
    if (lstatSync(path).size > maxFile) return { file, note: undefined }
    return { file, note: parseNote(file, readFileSync(path, 'utf8'), titles) }
  })
}

async function preview(store: Store, projectId: string, source: string) {
  const { rows } = await store.pool.query<Memory>('SELECT * FROM nexo_memories WHERE "projectId"=$1', [
    projectId,
  ])
  const saved = new Map(rows.map((m) => [m.slug, m]))
  const seen = new Set<string>()
  return load(source).map(({ file, note }) => {
    const problem = !note
      ? 'Arquivo grande demais.'
      : !note.slug || !note.body
        ? 'Sem nome ou sem texto.'
        : note.body.length > bodyLength
          ? `Passa de ${bodyLength.toLocaleString('pt-BR')} caracteres.`
          : hasCredential(note.title, note.summary, note.body)
            ? 'Contém uma credencial.'
            : seen.has(note.slug)
              ? 'Repete o nome de outra nota.'
              : undefined
    if (note) seen.add(note.slug)
    const old = note && saved.get(note.slug)
    const same =
      !!old && (['kind', 'title', 'summary', 'body'] as const).every((key) => old[key] === note[key])
    const item: ImportItem = {
      file,
      title: note?.title || file,
      summary: note?.summary ?? '',
      kind: note?.kind ?? 'context',
      state: problem ? 'blocked' : !old ? 'new' : same ? 'same' : 'changed',
      problem,
      sensitive: !!note && sensitive.test(note.summary + '\n' + note.body),
    }
    return { item, note, version: old?.version }
  })
}

export async function memoryRequest(store: Store, op: string, input: unknown) {
  const { projectId } = parse(z.object({ projectId: uuid }), input)
  if (op === 'memory_sources') {
    const project = (await store.listProjects()).find((p) => p.id === projectId)
    if (!project) fail(404, 'Projeto não encontrado.')
    return sources(project.repo)
  }
  // O nome vem da lista: nada de separadores nem de subir diretórios.
  const { source } = parse(z.object({ source: z.string().regex(/^[A-Za-z0-9-]{1,255}$/) }), input)
  const found = await preview(store, projectId, source)
  if (op === 'memory_preview') return found.map((f) => f.item)
  if (op !== 'memory_import') fail(404, 'Operação não encontrada.')
  const { files, actor } = parse(
    z.object({
      files: z.array(z.string().max(255)).min(1).max(500),
      actor: z.string().trim().min(1).max(120).optional(),
    }),
    input,
  )
  const result = { created: 0, updated: 0, failed: [] as { file: string; message: string }[] }
  for (const file of new Set(files)) {
    const entry = found.find((f) => f.item.file === file)
    if (entry?.item.state === 'same') continue
    try {
      if (!entry?.note || entry.item.state === 'blocked')
        fail(400, entry?.item.problem ?? 'Arquivo não encontrado.')
      await store.writeMemory({ projectId, ...entry.note, version: entry.version, actor })
      if (entry.version) result.updated++
      else result.created++
    } catch (e) {
      if (!(e instanceof Error && 'status' in e)) throw e
      result.failed.push({ file, message: e.message })
    }
  }
  return result
}
