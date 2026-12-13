import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { profileDirectory } from './admin-permissions.js'
import { fail } from './management.js'
import {
  createWorktree,
  fingerprint,
  inspectRoot,
  removeItem,
  scanStorage,
  type Candidate,
} from './storage-git.js'
import type { Store } from './store.js'
import { providers, type Project } from './types.js'

const projectId = z.uuid().toLowerCase()
const id = z.string().regex(/^[0-9a-f]{24}$/)
const agent = z.string().trim().min(1).max(120)
const reason = z.string().trim().min(1).max(400)
const branch = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/)
const cacheMinutes = z.number().int().min(0).max(1440)
const root = z.string().trim().min(1).max(4096).nullable()
const inventory = { projectId, refresh: z.boolean().optional() }
const suggest = { projectId, id, reason, agent }
const create = { projectId, branch, agent }
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('storage_inventory'), ...inventory }),
  z.strictObject({
    op: z.literal('storage_configure'),
    projectId,
    root: root.optional(),
    cacheMinutes: cacheMinutes.optional(),
  }),
  z.strictObject({ op: z.literal('storage_create'), ...create, agent: agent.optional() }),
  z.strictObject({ op: z.literal('storage_mark'), projectId, id, keep: z.boolean() }),
  z.strictObject({ op: z.literal('storage_preview'), projectId, id }),
  z.strictObject({
    op: z.literal('storage_clean'),
    projectId,
    id,
    token: z.string().regex(/^[0-9a-f]{64}$/),
    confirm: z.literal(true),
  }),
  z.strictObject({ op: z.literal('storage_suggest'), ...suggest }),
])
type Request = z.infer<typeof request>
const suggestion = z.strictObject({ agent, reason, at: z.iso.datetime() })
const settings = z.strictObject({
  root,
  cacheMinutes,
  revision: z.uuid(),
  protected: z.array(id),
  suggestions: z.record(id, z.strictObject({ state: z.string(), detail: suggestion })),
})
type Settings = z.infer<typeof settings>

export type StorageItem = {
  id: string
  kind: 'worktree' | 'cache'
  name: string
  path: string
  branch: string | null
  main: boolean
  bytes: number
  modifiedAt: string | null
  reason: string | null
  keep: boolean
  suggestion: z.infer<typeof suggestion> | null
}
export type StorageReport = {
  root: string | null
  cacheMinutes: number
  scannedAt: string | null
  cached: boolean
  items: StorageItem[]
  preview?: { id: string; token: string; bytes: number }
}

function personalTool<S extends z.ZodRawShape>(
  op: 'storage_inventory' | 'storage_create' | 'storage_suggest',
  description: string,
  shape: S,
) {
  const schema = z.strictObject(shape)
  return {
    description,
    schema,
    readOnly: op === 'storage_inventory',
    async run(store: Store, input: unknown) {
      const args = request.parse({ ...schema.parse(input), op })
      const report = await execute(store, args)
      if (args.op === 'storage_suggest') return { id: args.id, suggested: true }
      if (args.op === 'storage_create') {
        const tree = report.items.find((x) => x.kind === 'worktree' && x.branch === args.branch)
        return { id: tree?.id, branch: args.branch, path: tree?.path }
      }
      return {
        configured: !!report.root,
        cached: report.cached,
        scannedAt: report.scannedAt,
        items: report.items.map(({ id, name, kind, branch, bytes, reason, keep, suggestion }) => ({
          id,
          name,
          kind,
          branch,
          bytes,
          reason,
          keep,
          suggestion,
        })),
      }
    },
  }
}

// Neither a path nor a cleanup capability can be supplied by a tool.
export const storageActions = {
  storage_inventory: personalTool(
    'storage_inventory',
    'Consulte sob demanda. Se configured=false, peça o vínculo em Espaço no Mac. reason indica bloqueio. Use refresh para atualizar.',
    inventory,
  ),
  storage_create: personalTool(
    'storage_create',
    'Crie uma worktree com nova branch a partir do HEAD do repositório configurado no Mac. Informe o agente cadastrado.',
    create,
  ),
  storage_suggest: personalTool(
    'storage_suggest',
    'Sugira um item do inventário para limpeza. Explique por que está livre. Só a pessoa confirma a limpeza no Mac.',
    suggest,
  ),
}

export function storageRequest(store: Store, op: string, data: unknown): Promise<StorageReport> {
  const args = request.parse({ ...z.record(z.string(), z.unknown()).parse(data), op })
  if ('agent' in args) fail(403, 'Use o MCP pessoal para enviar sugestões como agente.')
  return execute(store, args)
}

const memo = new Map<string, { revision: string; report: StorageReport }>()
const previews = new Map<string, { token: string; expires: number; revision: string; fingerprint: string }>()

async function load(file: string): Promise<Settings> {
  try {
    return settings.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      fail(422, 'Não foi possível ler os ajustes de espaço deste projeto.')
    return { root: null, cacheMinutes: 10, revision: randomUUID(), protected: [], suggestions: {} }
  }
}

async function save(file: string, config: Settings) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomBytes(12).toString('hex')
  await writeFile(temp, JSON.stringify(config), { flag: 'wx', mode: 0o600 })
  await rename(temp, file)
}

async function authorize(c: PoolClient, store: Store, args: Request) {
  const name = 'agent' in args ? args.agent : undefined
  const {
    rows: [p],
  } = await c.query<
    Pick<Project, 'locked' | 'allowedAgents' | 'allowedProviders'> & { provider: string | null }
  >(
    `
    SELECT p.locked,p."allowedAgents",p."allowedProviders",a.provider
    FROM nexo_projects p LEFT JOIN nexo_agents a ON a."projectId"=p.id AND a.name=$2
    WHERE p.id=$1 AND p."deletedAt" IS NULL`,
    [args.projectId, name],
  )
  if (!p) fail(404, 'O projeto não está disponível.')
  if (p.locked && args.op !== 'storage_inventory') fail(409, 'O projeto está bloqueado.')
  if (name) {
    if (!p.provider) fail(403, 'Cadastre o agente no projeto primeiro.')
    const client = store.currentActor().toLowerCase()
    const provider = providers.find((x) => client.includes(x.toLowerCase())) ?? 'Outro'
    if (
      (p.allowedAgents.length && !p.allowedAgents.includes(name)) ||
      (p.allowedProviders.length && !p.allowedProviders.includes(p.provider)) ||
      ((p.allowedAgents.length || p.allowedProviders.length) && provider !== p.provider)
    )
      fail(403, 'Agente ou provedor não autorizado no projeto.')
  }
  const profile = profileDirectory(store.pool)
  if (!profile) fail(403, 'A conexão não possui um perfil local.')
  return join(profile, 'storage', args.projectId + '.json')
}

async function execute(store: Store, args: Request): Promise<StorageReport> {
  const c = await store.pool.connect()
  let discard = false,
    acquired = false
  const key = ['nexo:storage:' + args.projectId]
  try {
    // A notificação pode chegar ao painel antes do unlock do cliente que sugeriu a limpeza.
    // Leituras aguardam a gravação com o statement_timeout do pool. Escritas concorrentes falham cedo.
    if (args.op === 'storage_inventory') {
      await c.query('SELECT pg_advisory_lock(hashtextextended($1,0))', key)
      acquired = true
    } else {
      const lock = await c.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok', key)
      acquired = lock.rows[0].ok
    }
    if (!acquired) fail(409, 'Já existe uma operação de espaço neste projeto. Aguarde e tente novamente.')
    const file = await authorize(c, store, args)
    const actor = ('agent' in args && args.agent) || 'Você'
    const result = await perform(file, args).catch((err: unknown) => {
      if (err instanceof Error && 'status' in err) throw err
      fail(
        422,
        'Não foi possível acessar os arquivos locais. Confira as permissões da pasta e atualize o inventário.',
      )
    })
    if (result.action)
      await c.query(
        `
      WITH event AS (INSERT INTO nexo_activity ("projectId",actor,action) VALUES ($1,$2,$3) RETURNING id)
      SELECT pg_notify('nexo_change',$1::uuid::text)`,
        [args.projectId, actor, result.action],
      )
    return result.report
  } finally {
    try {
      if (acquired) await c.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', key)
    } catch {
      discard = true
    }
    c.release(discard)
  }
}

async function perform(file: string, args: Request): Promise<{ report: StorageReport; action?: string }> {
  const config = await load(file)
  const previous = memo.get(file)
  const revision = config.revision
  const cached = previous?.report
  if (
    args.op === 'storage_inventory' &&
    !args.refresh &&
    cached?.scannedAt &&
    previous?.revision === revision &&
    Date.now() - Date.parse(cached.scannedAt) < config.cacheMinutes * 60_000
  )
    return { report: { ...cached, cached: true } }

  let action: string | undefined
  let preview: StorageReport['preview']
  let candidates: Candidate[] = []
  if (args.op === 'storage_configure') {
    if (args.root !== undefined) {
      const target = args.root === null ? null : await inspectRoot(args.root)
      if (target !== config.root) {
        config.root = target
        config.protected = []
        config.suggestions = {}
      }
    }
    config.cacheMinutes = args.cacheMinutes ?? config.cacheMinutes
    action = 'atualizou os ajustes de espaço no Mac'
  }
  if (!config.root && !['storage_inventory', 'storage_configure'].includes(args.op))
    fail(409, 'Vincule a pasta principal do repositório no app Nexo.')
  if (config.root) {
    const path = await inspectRoot(config.root)
    if (args.op === 'storage_create') {
      await createWorktree(path, args.branch)
      action = 'criou a worktree ' + args.branch
    }
    candidates = await scanStorage(path)
    if ('id' in args) {
      const item = candidates.find((x) => x.id === args.id)
      if (!item) {
        previews.delete(file + args.id)
        fail(404, 'Item ausente. Atualize o inventário.')
      }
      const keep = config.protected.includes(args.id)
      if (args.op === 'storage_mark') {
        config.protected = config.protected.filter((x) => x !== args.id)
        if (args.keep) {
          config.protected.push(args.id)
          delete config.suggestions[args.id]
        }
        action = (args.keep ? 'protegeu ' : 'retirou a proteção de ') + item.name
      } else {
        const key = file + args.id
        const ticket = previews.get(key)
        previews.delete(key)
        if (keep) fail(409, 'A proteção manual impede a limpeza.')
        if (item.reason) fail(409, item.reason)
        if (args.op === 'storage_suggest') {
          config.suggestions[item.id] = {
            state: item.fingerprint,
            detail: { agent: args.agent, reason: args.reason, at: new Date().toISOString() },
          }
          action = 'sugeriu a limpeza de ' + item.name
        } else if (args.op === 'storage_preview') {
          for (const [key, value] of previews) if (value.expires <= Date.now()) previews.delete(key)
          const token = randomBytes(32).toString('hex')
          previews.set(key, {
            token,
            expires: Date.now() + 120_000,
            revision,
            fingerprint: await fingerprint(item),
          })
          preview = { id: args.id, token, bytes: item.bytes }
        } else {
          if (
            !ticket ||
            ticket.token !== args.token ||
            ticket.expires < Date.now() ||
            ticket.revision !== revision ||
            ticket.fingerprint !== (await fingerprint(item))
          )
            fail(409, 'Prévia expirada ou item alterado. Confira os dados novamente.')
          await removeItem(path, item)
          delete config.suggestions[item.id]
          action =
            item.kind === 'cache'
              ? 'moveu o cache ' + item.name + ' para a Lixeira'
              : 'removeu a worktree ' + item.name + ' e manteve a branch'
          candidates = await scanStorage(path)
        }
      }
    }
  }
  if (action) {
    memo.delete(file)
    for (const key of previews.keys()) if (key.startsWith(file)) previews.delete(key)
    config.revision = randomUUID()
    await save(file, config)
  }
  const report: StorageReport = {
    root: config.root,
    cacheMinutes: config.cacheMinutes,
    scannedAt: config.root ? new Date().toISOString() : null,
    cached: false,
    items: candidates.map(({ fingerprint: state, ...item }) => {
      const hint = config.suggestions[item.id]
      const keep = config.protected.includes(item.id)
      return {
        ...item,
        keep,
        reason: keep ? 'Proteção manual ativa.' : item.reason,
        suggestion: !item.reason && !keep && hint?.state === state ? hint.detail : null,
      }
    }),
  }
  if (config.cacheMinutes && report.scannedAt) {
    if (memo.size >= 64) memo.delete(memo.keys().next().value!)
    memo.set(file, { revision: config.revision, report })
  }
  return { report: preview ? { ...report, preview } : report, action }
}
