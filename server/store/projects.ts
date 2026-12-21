import { transaction, loadTask } from './db.js'
import type { Pool } from 'pg'
import { z } from 'zod'
import {
  fail,
  checkVersion,
  checkDependencies,
  disallowReferences,
  endWork,
  remapColumns,
} from '../management.js'
import {
  providers,
  type Agent,
  type CreateProject,
  type Project,
  type Task,
  type UpdateProject,
} from '../types.js'
import {
  uuid,
  person,
  newProject,
  projectPatch,
  busy,
  githubKey,
  taskJson,
  TrashAction,
  Change,
  taskChange,
  projectChange,
  parse,
} from '../store-schemas.js'
import {
  sessionActive,
  mcp,
  canAdmin,
  mcpActor,
  rememberAgent,
  restricted,
  authorize,
  lockIntegrations,
  requireLease,
  one,
  lockProject,
  record,
} from '../store-support.js'

export async function createAgent(
  pool: Pool,
  input: { projectId: string; name: string; provider: string },
): Promise<Agent> {
  const { projectId, name, provider } = parse(
    z.object({ projectId: uuid, name: person, provider: z.enum(providers) }),
    input,
  )
  return transaction(pool, async (c) => {
    const p = await lockProject(c, { projectId })
    if (mcp.getStore() && restricted(p)) fail(403, 'O cadastro de agentes requer o proprietário.')
    const { rows } = await c.query<Agent>(`SELECT * FROM nexo_agents WHERE "projectId"=$1 AND name=$2`, [
      projectId,
      name,
    ])
    if (rows[0]?.provider === provider) return rows[0]
    if (rows[0] && rows[0].provider !== 'Outro')
      fail(409, 'O nome já está vinculado a outro provedor neste projeto.')
    await rememberAgent(c, projectId, name, provider, true)
    const a = await one<Agent>(c, `SELECT * FROM nexo_agents WHERE "projectId"=$1 AND name=$2`, [
      projectId,
      name,
    ])
    await record(
      c,
      projectId,
      mcp.getStore()?.client ?? 'Você',
      'cadastrou o agente ' + name + ' (' + provider + ')',
    )
    return a
  })
}

export async function listAgents(pool: Pool, input: { projectId: string }): Promise<Agent[]> {
  const { projectId } = parse(z.object({ projectId: uuid }), input)
  return (
    await pool.query<Agent>(
      'SELECT * FROM nexo_agents WHERE "projectId"=$1 AND EXISTS(SELECT 1 FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NULL) ORDER BY name',
      [projectId],
    )
  ).rows
}

export async function createProject(pool: Pool, input: CreateProject) {
  const p = parse(newProject, input)
  if (mcp.getStore() && (p.allowedAgents.length || p.allowedProviders.length))
    fail(403, 'O proprietário controla as permissões no aplicativo.')
  return transaction(pool, async (c) => {
    const { project } = await one<{ project: Project }>(
      c,
      `INSERT INTO nexo_projects AS p
      (key,name,description,color,repo,columns,"allowedAgents","allowedProviders","labelColors","pauseOnReview",icon)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING to_jsonb(p) AS project`,
      [
        p.key,
        p.name,
        p.description,
        p.color,
        p.repo,
        JSON.stringify(p.columns),
        p.allowedAgents,
        p.allowedProviders,
        JSON.stringify(p.labelColors),
        p.pauseOnReview,
        p.icon,
      ],
    )
    await record(c, project.id, mcpActor(p.actor), 'criou o projeto ' + project.name)
    return project
  })
}

export async function updateProject(pool: Pool, input: UpdateProject) {
  const data = parse(projectPatch, input)
  return transaction(pool, async (c) => {
    const policy = data.allowedAgents !== undefined || data.allowedProviders !== undefined
    const stateChange = data.archived !== undefined || data.locked !== undefined
    if ((policy || stateChange) && !canAdmin(data.projectId, pool))
      fail(403, 'O proprietário controla bloqueios e permissões no aplicativo.')
    const field = data.archived !== undefined ? 'archived' : 'locked'
    if (stateChange && Object.keys(data).some((k) => !['projectId', 'version', field, 'actor'].includes(k)))
      fail(400, 'Altere o bloqueio ou arquivamento separadamente.')
    const old = await lockProject(c, data, { unlock: data.locked === false || data.archived === false })
    if (
      data.version !== undefined ||
      data.columns ||
      data.labelColors ||
      data.templates ||
      data.pauseOnReview !== undefined ||
      policy ||
      stateChange
    )
      checkVersion(old.version, data.version)
    if (old.archived && data.locked === false) fail(409, 'Desarquive o projeto para voltar a editá-lo.')
    if (!old.archived && data.archived === false) fail(409, 'O projeto não está arquivado.')
    const p = { ...old, ...data, locked: data.archived ?? data.locked ?? old.locked }
    if (stateChange || policy) await lockIntegrations(c, p.id)
    if (policy && p.allowedAgents.length) {
      const selected = await c.query(
        `SELECT provider FROM nexo_agents WHERE "projectId"=$1 AND name=ANY($2::text[])`,
        [p.id, p.allowedAgents],
      )
      if (
        selected.rowCount !== p.allowedAgents.length ||
        (p.allowedProviders.length && selected.rows.some((a) => !p.allowedProviders.includes(a.provider)))
      ) {
        fail(400, 'Escolha agentes cadastrados de provedores permitidos.')
      }
    }
    if (
      p.locked ||
      (policy &&
        (JSON.stringify(p.allowedAgents) !== JSON.stringify(old.allowedAgents) ||
          JSON.stringify(p.allowedProviders) !== JSON.stringify(old.allowedProviders)))
    )
      await endWork(c, p.id)
    if (data.columns) await remapColumns(c, old, p)
    if (p.repo !== old.repo) {
      const { ok, linked } = await one<{ ok: boolean; linked: boolean }>(
        c,
        `
        SELECT pg_try_advisory_xact_lock(${githubKey}) AS ok,
        EXISTS(SELECT 1 FROM nexo_tasks WHERE "projectId"=$1 AND "githubIssue" IS NOT NULL) AS linked`,
        [old.id],
      )
      if (!ok) fail(409, busy)
      if (linked)
        fail(409, 'Há issues vinculadas a este repositório. Crie outro projeto para trocar o repositório.')
    }
    const { project } = await one<{ project: Project }>(
      c,
      `UPDATE nexo_projects p
      SET name=$2,description=$3,color=$4,repo=$5,"updatedAt"=clock_timestamp(),version=version+1,
        columns=$6,"allowedAgents"=$7,"allowedProviders"=$8,"labelColors"=$9,locked=$10,archived=$11,"pauseOnReview"=$12,
        templates=$13,icon=$14 WHERE id=$1
      RETURNING to_jsonb(p) AS project`,
      [
        old.id,
        p.name,
        p.description,
        p.color,
        p.repo,
        JSON.stringify(p.columns),
        p.allowedAgents,
        p.allowedProviders,
        JSON.stringify(p.labelColors),
        p.locked,
        p.archived,
        p.pauseOnReview,
        JSON.stringify(p.templates ?? []),
        p.icon ?? null,
      ],
    )
    const action =
      data.archived !== undefined
        ? p.archived
          ? 'arquivou o projeto '
          : 'desarquivou o projeto '
        : data.locked !== undefined
          ? p.locked
            ? 'bloqueou o projeto '
            : 'desbloqueou o projeto '
          : policy
            ? 'alterou as permissões de '
            : data.columns
              ? 'atualizou as etapas de '
              : 'atualizou o projeto '
    await record(c, old.id, mcpActor(data.actor), action + project.name)
    return project
  })
}

export async function manageProject(pool: Pool, action: TrashAction, input: Change & { projectId: string }) {
  const x = parse(projectChange, input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, x, { trash: action !== 'trash' })
    checkVersion(p.version, x.version)
    await lockIntegrations(c, p.id)
    if (action === 'trash') {
      const active = await c.query(
        `SELECT 1 FROM nexo_tasks t WHERE t."projectId"=$1 AND
        (t.locked OR ($2::uuid IS NOT NULL AND EXISTS (SELECT FROM nexo_sessions s
           WHERE s."taskId"=t.id AND s."processId"<>$2 AND ${sessionActive}))) LIMIT 1`,
        [p.id, mcp.getStore()?.processId],
      )
      if (active.rowCount) fail(409, 'O projeto contém tarefas bloqueadas ou em execução por outra sessão.')
      await endWork(c, p.id)
    }
    if (action === 'purge') {
      if (x.confirm !== true) fail(400, 'Confirme a exclusão definitiva.')
      await c.query('DELETE FROM nexo_projects WHERE id=$1 AND "deletedAt" IS NOT NULL', [p.id])
      await c.query("SELECT pg_notify('nexo_change',$1)", [p.id])
      return { id: p.id, purged: true }
    }
    const { project } = await one<{ project: Project }>(
      c,
      `UPDATE nexo_projects p SET
      "deletedAt"=CASE WHEN $2 THEN statement_timestamp() END,
      "updatedAt"=statement_timestamp(),version=version+1 WHERE id=$1 RETURNING to_jsonb(p) AS project`,
      [p.id, action === 'trash'],
    )
    await record(
      c,
      p.id,
      mcpActor(x.actor),
      action === 'trash' ? 'moveu ' + p.name + ' para a lixeira' : 'restaurou o projeto ' + p.name,
    )
    return project
  })
}

export async function manageTask(pool: Pool, action: TrashAction, input: Change & { taskId: string }) {
  const x = parse(taskChange, input)
  return transaction(pool, async (c) => {
    const p = await lockProject(c, x)
    await lockIntegrations(c, p.id)
    const old = await loadTask(c, x.taskId)
    checkVersion(old.version, x.version)
    if (!!old.deletedAt !== (action !== 'trash')) fail(409, 'Confira se a tarefa está na lixeira.')
    if (old.locked) fail(409, 'A tarefa está bloqueada.')
    await requireLease(c, old.id)
    const key = p.key + '-' + old.number
    if (action === 'purge') {
      if (x.confirm !== true) fail(400, 'Confirme a exclusão definitiva.')
      await disallowReferences(c, old.id)
      await c.query(
        `INSERT INTO nexo_task_sequences("projectId",last_number) VALUES($1,$2)
        ON CONFLICT ("projectId") DO UPDATE SET last_number=greatest(nexo_task_sequences.last_number,excluded.last_number)`,
        [p.id, old.number],
      )
      await c.query('DELETE FROM nexo_tasks WHERE id=$1 AND "deletedAt" IS NOT NULL', [old.id])
      await record(c, p.id, mcpActor(x.actor), 'excluiu definitivamente ' + key, null, null, null, {
        eventKind: 'purge',
      })
      return { id: old.id, purged: true }
    }
    let pos = old.position
    const lane = old.columnId || old.status
    if (action === 'trash') {
      await disallowReferences(c, old.id)
      await endWork(c, p.id, old.id)
      await c.query(
        `UPDATE nexo_tasks SET position=position-1 WHERE "projectId"=$1 AND "laneKey"=$2 AND position>$3`,
        [p.id, lane, pos],
      )
    } else {
      await checkDependencies(c, p, old, old.id)
      if (old.assignee) await authorize(c, p, old.assignee)
      const { n } = await one<{ n: number }>(
        c,
        `SELECT count(*)::int AS n FROM nexo_tasks WHERE "projectId"=$1 AND "laneKey"=$2`,
        [p.id, lane],
      )
      pos = Math.min(pos, n)
      await c.query(
        `UPDATE nexo_tasks SET position=position+1 WHERE "projectId"=$1 AND "laneKey"=$2 AND position>=$3`,
        [p.id, lane, pos],
      )
    }
    const { task } = await one<{ task: Task }>(
      c,
      `UPDATE nexo_tasks t SET "deletedAt"=CASE WHEN $2 THEN statement_timestamp() END,
      position=$3,"updatedAt"=statement_timestamp(),version=$4::int+1 WHERE id=$1 RETURNING ${taskJson} AS task`,
      [old.id, action === 'trash', pos, old.version],
    )
    await record(
      c,
      p.id,
      mcpActor(x.actor),
      action === 'trash' ? 'moveu ' + key + ' para a lixeira' : 'restaurou ' + key,
      old.id,
      null,
      null,
      { eventKind: action },
    )
    return task
  })
}
