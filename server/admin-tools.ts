import { z } from 'zod'
import { adminEnabled, propose } from './admin-permissions.js'
import { manageAccess } from './members.js'
import { health } from './health.js'
import { addWebhook, listWebhooks, removeWebhook } from './webhooks.js'
import type { Store } from './store.js'

const access = z
  .object({
    projectId: z.uuid(),
    operation: z.enum(['list', 'audit', 'invite', 'revoke']),
    id: z.uuid().optional(),
    name: z.string().optional(),
    role: z.enum(['viewer', 'editor', 'agent']).optional(),
    days: z.number().int().optional(),
    confirm: z.literal(true).optional(),
  })
  .strict()
const empty = z.object({}).strict()
const hooks = z
  .object({
    projectId: z.uuid(),
    operation: z.enum(['list', 'add', 'remove']),
    url: z.string().optional(),
    id: z.uuid().optional(),
    confirm: z.literal(true).optional(),
  })
  .strict()
export const adminActions = {
  system_health: {
    description: 'Consulte PostgreSQL, o último backup verificado e os sinais do MCP remoto e Redis.',
    readOnly: true,
    schema: empty,
    async run(store: Store, input: unknown) {
      empty.parse(input)
      const { checkedAt, postgres, remote, backup } = await health(store)
      return {
        checkedAt,
        backup,
        postgres,
        remote: remote && {
          online: remote.online,
          checkedAt: remote.checkedAt,
          uptimeSeconds: remote.uptimeSeconds,
          redis: remote.redis,
        },
      }
    },
  },
  manage_access: {
    description:
      'Administração pessoal ativada no Mac. Liste identidades, veja auditoria recente, proponha convite (name, role, days) ou revogue por id com confirm. A pessoa gera a chave no app.',
    readOnly: false,
    schema: access,
    async run(store: Store, input: unknown) {
      const { projectId, operation, id, confirm, name, role, days } = access.parse(input)
      if (!adminEnabled(projectId, store.pool))
        throw Object.assign(Error('Ative Administração via MCP em Permissões dos agentes neste Mac.'), {
          status: 403,
        })
      if (operation === 'invite') {
        propose(projectId, store.pool, { name, role, days: days ?? 30 })
        return { pending: true, message: 'Revise em Acessos no Nexo e gere a chave privada.' }
      }
      if (operation === 'revoke') {
        z.literal(true).parse(confirm)
        return manageAccess(store, 'revoke', { projectId, id })
      }
      const result = await manageAccess(store, 'members', { projectId })
      if (result.members && result.audit)
        return operation === 'list' ? result.members : result.audit.slice(0, 20)
      throw Error('Resposta inesperada.')
    },
  },
  manage_webhooks: {
    description:
      'Administração pessoal ativada no Mac. Liste, cadastre (url https, devolve o segredo uma vez) ou remova (id com confirm) webhooks de saída do projeto. Cada atividade é enviada assinada em X-Nexo-Signature-256. Publicação externa: só com autorização explícita.',
    readOnly: false,
    schema: hooks,
    async run(store: Store, input: unknown) {
      const { projectId, operation, url, id, confirm } = hooks.parse(input)
      if (!adminEnabled(projectId, store.pool))
        throw Object.assign(Error('Ative Administração via MCP em Permissões dos agentes neste Mac.'), {
          status: 403,
        })
      if (operation === 'add') return addWebhook(store.pool, { projectId, url })
      if (operation === 'remove') {
        z.literal(true).parse(confirm)
        return removeWebhook(store.pool, { projectId, id })
      }
      return listWebhooks(store.pool, { projectId })
    },
  },
}
