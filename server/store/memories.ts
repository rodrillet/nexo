import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from '../management.js'
import { actor as actorName, parse, uuid } from '../store-schemas.js'
import { lockProject, mcpActor, one, record } from '../store-support.js'
import { memoryKinds, type Memory, type MemoryDetail, type MemoryHit } from '../types.js'
import { transaction } from './db.js'

/**
 * Memória do projeto: notas duradouras que qualquer agente grava e consulta. O brief
 * leva só o índice (memoryIndex); o texto é lido sob demanda, para caber no contexto.
 */
export const memoriesSchema = `
CREATE TABLE IF NOT EXISTS nexo_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  kind text NOT NULL CHECK (kind IN (${memoryKinds.map((k) => `'${k}'`).join(',')})),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  summary text NOT NULL CHECK (char_length(summary) <= 200),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  author text NOT NULL,
  "taskId" uuid REFERENCES nexo_tasks(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT nexo_memories_slug UNIQUE ("projectId",slug)
);
CREATE INDEX IF NOT EXISTS nexo_memories_recent ON nexo_memories ("projectId","updatedAt" DESC,id);
CREATE INDEX IF NOT EXISTS nexo_memories_task ON nexo_memories ("taskId") WHERE "taskId" IS NOT NULL;
CREATE TABLE IF NOT EXISTS nexo_memory_versions (
  "memoryId" uuid NOT NULL REFERENCES nexo_memories(id) ON DELETE CASCADE,
  version integer NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  body text NOT NULL,
  author text NOT NULL,
  "createdAt" timestamptz NOT NULL,
  PRIMARY KEY ("memoryId",version)
);`

export const memoryLimit = 500
export const bodyLength = 20000
const keptVersions = 20
const indexed = 20

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !/[\x00-\x1f\x7f\u2028\u2029]/.test(text), 'Use uma linha.')
export const memorySlug = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
export const memoryFields = {
  kind: z.enum(memoryKinds),
  title: line(120).min(1),
  summary: line(200),
  body: z.string().trim().min(1).max(bodyLength),
}

/** Formatos inconfundíveis de credencial. Memória é lida por todos os agentes e convidados do projeto. */
const credential =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|nx_[a-f0-9]{64})/
export const hasCredential = (...texts: string[]) => texts.some((text) => credential.test(text))

const accents = 'áàâãäåéèêëíìîïóòôõöúùûüçñ'
const plain = 'aaaaaaeeeeiiiiooooouuuucn'
// As maiúsculas acentuadas entram no mapa: lower() não as converte em bancos com locale C.
const foldSql = (text: string) =>
  `lower(translate(${text},'${accents + accents.toUpperCase()}','${plain + plain}'))`
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/** Palavras da busca, sem repetição. As de até duas letras só contam se não houver outras. */
function termsOf(text: string) {
  const words = [...new Set(fold(text).match(/[\p{L}\p{N}]+/gu) ?? [])]
  const long = words.filter((w) => w.length > 2)
  return (long.length ? long : words).slice(0, 12)
}

/** Índice para get_brief e get_context, dentro de uma consulta com o projeto em `project`. */
export const memoryIndex = (project: string) => `json_build_object(
  'total',(SELECT count(*)::int FROM nexo_memories m WHERE m."projectId"=${project}),
  'items',COALESCE((SELECT json_agg(m) FROM (SELECT slug,kind,title,summary FROM nexo_memories
    WHERE "projectId"=${project} ORDER BY "updatedAt" DESC,id LIMIT ${indexed}) m),'[]'))`

async function find(c: Pool | PoolClient, projectId: string, slug: string) {
  const { rows } = await c.query<Memory>('SELECT * FROM nexo_memories WHERE "projectId"=$1 AND slug=$2', [
    projectId,
    slug,
  ])
  return rows[0]
}

/** Notas que contêm as palavras, das que casam mais para as que casam menos. Sem busca, as recentes. */
export async function searchMemories(
  pool: Pool,
  input: { projectId: string; query?: string; kind?: Memory['kind']; limit?: number },
): Promise<{ total: number; items: MemoryHit[] }> {
  const { projectId, query, kind, limit } = parse(
    z.object({
      projectId: uuid,
      query: z.string().trim().max(200).default(''),
      kind: z.enum(memoryKinds).optional(),
      limit: z.number().int().min(1).max(memoryLimit).default(20),
    }),
    input,
  )
  const terms = termsOf(query)
  if (query && !terms.length) return { total: 0, items: [] }
  const { rows } = await pool.query<MemoryHit & { total: number }>(
    `SELECT m.slug,m.kind,m.title,m.summary,m.author,m.version,to_jsonb(m."updatedAt") AS "updatedAt",
      CASE WHEN hit.at>0 THEN substring(m.body FROM greatest(1,hit.at-60) FOR 200) END AS snippet,
      count(*) OVER()::int AS total
    FROM nexo_memories m JOIN nexo_projects p ON p.id=m."projectId" AND p."deletedAt" IS NULL
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE head OR at>0) AS matched,count(*) FILTER (WHERE head) AS heads,
        min(nullif(at,0)) AS at
      FROM (SELECT strpos(${foldSql(`m.slug||' '||m.title||' '||m.summary`)},term)>0 AS head,
        strpos(${foldSql('m.body')},term) AS at FROM unnest($3::text[]) term) each_term
    ) hit
    WHERE m."projectId"=$1 AND ($2::text IS NULL OR m.kind=$2) AND (cardinality($3::text[])=0 OR hit.matched>0)
    ORDER BY hit.matched DESC,hit.heads DESC,m."updatedAt" DESC,m.id LIMIT $4`,
    [projectId, kind ?? null, terms, limit],
  )
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _, ...item }) => item) }
}

/** Texto completo, ligações nos dois sentidos e versões. `revision` devolve o conteúdo de uma anterior. */
export async function readMemory(
  pool: Pool,
  input: { projectId: string; slug: string; revision?: number },
): Promise<MemoryDetail> {
  const { projectId, slug, revision } = parse(
    z.object({ projectId: uuid, slug: memorySlug, revision: z.number().int().positive().optional() }),
    input,
  )
  const { rows } = await pool.query<MemoryDetail>(
    `SELECT m.*,to_jsonb(m."createdAt") AS "createdAt",to_jsonb(m."updatedAt") AS "updatedAt",
      (SELECT p.key||'-'||t.number FROM nexo_tasks t WHERE t.id=m."taskId" AND t."deletedAt" IS NULL) AS "taskKey",
      COALESCE((SELECT json_agg(json_build_object('slug',l.slug,'title',o.title) ORDER BY l.slug)
        FROM (SELECT DISTINCT r[1] AS slug FROM regexp_matches(m.body,'\\[\\[([a-z0-9-]+)\\]\\]','g') r) l
        LEFT JOIN nexo_memories o ON o."projectId"=m."projectId" AND o.slug=l.slug WHERE l.slug<>m.slug),'[]') AS links,
      COALESCE((SELECT json_agg(json_build_object('slug',o.slug,'title',o.title) ORDER BY o.slug)
        FROM nexo_memories o WHERE o."projectId"=m."projectId" AND o.id<>m.id
        AND strpos(o.body,'[['||m.slug||']]')>0),'[]') AS backlinks,
      COALESCE((SELECT json_agg(json_build_object('version',v.version,'author',v.author,'createdAt',v."createdAt")
        ORDER BY v.version DESC) FROM nexo_memory_versions v WHERE v."memoryId"=m.id),'[]') AS versions
    FROM nexo_memories m JOIN nexo_projects p ON p.id=m."projectId" AND p."deletedAt" IS NULL
    WHERE m."projectId"=$1 AND m.slug=$2`,
    [projectId, slug],
  )
  const memory = rows[0] ?? fail(404, 'Memória não encontrada neste projeto.')
  if (!revision || revision === memory.version) return memory
  const old = await pool.query<Pick<Memory, 'kind' | 'title' | 'summary' | 'body' | 'author'>>(
    'SELECT kind,title,summary,body,author FROM nexo_memory_versions WHERE "memoryId"=$1 AND version=$2',
    [memory.id, revision],
  )
  return { ...memory, ...(old.rows[0] ?? fail(404, 'Versão não encontrada.')), revision }
}

/** Notas cujo nome e título têm pelo menos metade das palavras da nova. */
async function similarTo(c: PoolClient, projectId: string, slug: string, text: string) {
  const terms = termsOf(text)
  if (!terms.length) return []
  const { rows } = await c.query<{ slug: string; title: string }>(
    `SELECT m.slug,m.title FROM nexo_memories m CROSS JOIN LATERAL (
      SELECT count(*) AS n FROM unnest($3::text[]) term
      WHERE strpos(${foldSql(`m.slug||' '||m.title`)},term)>0) hit
    WHERE m."projectId"=$1 AND m.slug<>$2 AND hit.n>=2 AND hit.n*2>=cardinality($3::text[])
    ORDER BY hit.n DESC,m."updatedAt" DESC LIMIT 3`,
    [projectId, slug, terms],
  )
  return rows
}

const write = z.object({
  projectId: uuid,
  slug: memorySlug,
  kind: memoryFields.kind.optional(),
  title: memoryFields.title.optional(),
  summary: memoryFields.summary.optional(),
  body: memoryFields.body.optional(),
  taskId: uuid.optional(),
  version: z.number().int().positive().optional(),
  actor: actorName,
})

/**
 * Cria ou atualiza pelo slug. Atualizar exige a versão lida: dois agentes escrevendo
 * a mesma nota não se sobrescrevem sem ver o texto um do outro.
 */
export async function writeMemory(pool: Pool, input: z.input<typeof write>) {
  const data = parse(write, input)
  if (hasCredential(data.title ?? '', data.summary ?? '', data.body ?? ''))
    fail(400, 'O texto parece conter uma credencial. Registre onde ela fica, nunca o valor.')
  return transaction(pool, async (c) => {
    await lockProject(c, data)
    if (data.taskId) {
      const task = await c.query(
        'SELECT 1 FROM nexo_tasks WHERE id=$1 AND "projectId"=$2 AND "deletedAt" IS NULL',
        [data.taskId, data.projectId],
      )
      if (!task.rowCount) fail(404, 'Tarefa não encontrada neste projeto.')
    }
    const old = await find(c, data.projectId, data.slug)
    const author = mcpActor(data.actor)
    const reply = (m: Memory) => ({ slug: m.slug, kind: m.kind, title: m.title, version: m.version })
    if (old) {
      if (data.version !== old.version)
        fail(
          409,
          `Já existe a memória ${data.slug}, na versão ${old.version}. Leia com read_memory e envie version para atualizar.`,
        )
      const next = {
        kind: data.kind ?? old.kind,
        title: data.title ?? old.title,
        summary: data.summary ?? old.summary,
        body: data.body ?? old.body,
        taskId: data.taskId ?? old.taskId,
      }
      if ((Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === old[key]))
        return { ...reply(old), similar: [] }
      await c.query(
        `INSERT INTO nexo_memory_versions ("memoryId",version,kind,title,summary,body,author,"createdAt")
         SELECT id,version,kind,title,summary,body,author,"updatedAt" FROM nexo_memories WHERE id=$1`,
        [old.id],
      )
      await c.query('DELETE FROM nexo_memory_versions WHERE "memoryId"=$1 AND version<=$2', [
        old.id,
        old.version - keptVersions,
      ])
      const saved = await one<Memory>(
        c,
        `UPDATE nexo_memories SET kind=$2,title=$3,summary=$4,body=$5,"taskId"=$6,author=$7,
          version=version+1,"updatedAt"=clock_timestamp() WHERE id=$1 RETURNING *`,
        [old.id, next.kind, next.title, next.summary, next.body, next.taskId, author],
      )
      await record(c, data.projectId, author, 'atualizou a memória: ' + saved.title, data.taskId)
      return { ...reply(saved), similar: [] }
    }
    if (data.version) fail(404, 'Memória não encontrada neste projeto.')
    if (!data.title || !data.body) fail(400, 'Uma memória nova precisa de title e body.')
    const { count } = await one<{ count: number }>(
      c,
      'SELECT count(*)::int AS count FROM nexo_memories WHERE "projectId"=$1',
      [data.projectId],
    )
    if (count >= memoryLimit) fail(409, `O projeto já tem ${memoryLimit} memórias. Apague ou junte algumas.`)
    const similar = await similarTo(c, data.projectId, data.slug, data.slug + ' ' + data.title)
    const saved = await one<Memory>(
      c,
      `INSERT INTO nexo_memories ("projectId",slug,kind,title,summary,body,author,"taskId")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        data.projectId,
        data.slug,
        data.kind ?? 'context',
        data.title,
        data.summary ?? '',
        data.body,
        author,
        data.taskId ?? null,
      ],
    )
    await record(c, data.projectId, author, 'registrou a memória: ' + saved.title, data.taskId)
    return { ...reply(saved), similar }
  })
}

/** Apaga a nota e as versões. A versão confirma que quem apaga viu o texto atual. */
export async function deleteMemory(
  pool: Pool,
  input: { projectId: string; slug: string; version: number; actor?: string },
) {
  const data = parse(
    z.object({
      projectId: uuid,
      slug: memorySlug,
      version: z.number().int().positive(),
      actor: actorName,
    }),
    input,
  )
  return transaction(pool, async (c) => {
    await lockProject(c, data)
    const old =
      (await find(c, data.projectId, data.slug)) ?? fail(404, 'Memória não encontrada neste projeto.')
    if (old.version !== data.version) fail(409, 'A memória mudou. Leia de novo antes de apagar.')
    await c.query('DELETE FROM nexo_memories WHERE id=$1', [old.id])
    await record(c, data.projectId, mcpActor(data.actor), 'apagou a memória: ' + old.title)
    return { slug: old.slug, title: old.title }
  })
}
