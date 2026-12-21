import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { hookCommand, installHooks, removeHooks } from './agents-install.js'
import { bindSelf, detachSelf, hook, readTranscript } from './cli-hook.js'
import { asksProject, bindLater } from './conversation.js'
import { detectClient } from './client-env.js'
import { home } from './connection.js'
import type { Brief } from './store-support.js'
import type { Note, Project, Task } from './types.js'
import { version } from './version.js'

/**
 * CLI para hooks, statusline e automações: fala com o MCP local do app pela
 * chave pessoal e só chama ações já registradas. Nenhuma regra vive aqui.
 */
export const commands = ['brief', 'note', 'release', 'link', 'open', 'hook', 'hooks', 'help'] as const
type Env = Record<string, string | undefined>
type Call = <T>(name: string, args: object) => Promise<T>
function hookClient(value: string | undefined) {
  if (value !== undefined && value !== 'codex')
    throw new Refused('Cliente de hooks desconhecido. Use --client codex.')
  return value
}

const help = `nexo ${version}: o Nexo para hooks, statusline e automações

  nexo brief   [--short]            próxima tarefa do agente e ação sugerida
  nexo note    <texto | ->          nota na tarefa em andamento (- lê a entrada padrão)
  nexo release                      libera a sessão da tarefa em andamento
  nexo link    [sha | URL]          põe o commit (HEAD por padrão), PR ou issue no rastro da tarefa
  nexo open    <NEX-12 | NEX>       abre a tarefa ou o quadro no app
  nexo hooks   <install | remove>   grava ou tira os hooks do Claude Code (--client codex: do Codex)
  nexo hook                         uso interno dos hooks: lê o evento na entrada padrão

Opções
  --agent <nome>     nome do agente no projeto (ou NEXO_AGENT)
  --project <chave>  chave ou id do projeto (ou NEXO_PROJECT); sem isso, usa o repositório git atual
  --task <NEX-12>    tarefa de note, release e link; sem isso, a tarefa em andamento do agente
                     (link usa antes a chave citada na mensagem do commit)
  --analysis         em note, registra como análise interna
  --json             saída em JSON

Requer o app Nexo aberto. Saída: 0 feito, 1 recusado, 2 Nexo indisponível.`

class Refused extends Error {}
class Offline extends Error {}

const stages: Record<string, string> = {
  todo: 'A fazer',
  doing: 'Em andamento',
  review: 'Em revisão',
  done: 'Concluída',
}

async function connect(env: Env) {
  const url = env.NEXO_MCP_URL || `http://127.0.0.1:${env.NEXO_MCP_PORT || 47831}/mcp`
  let token = env.NEXO_MCP_TOKEN
  try {
    token ??= readFileSync(join(home, 'mcp-token'), 'utf8').trim()
  } catch {
    throw new Offline('Chave local não encontrada. Abra o app Nexo uma vez.')
  }
  // O provedor da sessão vem do nome do cliente, como nas conexões dos agentes.
  const host = env.CODEX_THREAD_ID
    ? 'codex '
    : env.CLAUDECODE || env.CLAUDE_CODE_SESSION_ID
      ? 'claude-code '
      : ''
  const client = new Client({ name: host + 'nexo-cli', version })
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  })
  try {
    await client.connect(transport)
  } catch {
    throw new Offline('O Nexo não respondeu em ' + url + '. Abra o app.')
  }
  const call: Call = async (name, args) => {
    const result = await client.callTool({ name, arguments: { ...args } })
    const first = (result.content as { type: string; text?: string }[])[0]
    const text = first?.type === 'text' ? (first.text ?? '') : ''
    if (result.isError) throw new Refused(text || 'O Nexo recusou a operação.')
    return JSON.parse(text)
  }
  return {
    call,
    async close() {
      await transport.terminateSession().catch(() => {})
      await client.close().catch(() => {})
    },
  }
}

/** URL do commit no GitHub, aceitando só um SHA completo ou abreviado. */
export function commitUrl(repo: string, sha: string) {
  const id = sha.trim().toLowerCase()
  if (!/^[0-9a-f]{7,40}$/.test(id)) throw new Refused('Commit inválido: ' + sha.trim().slice(0, 60))
  return 'https://github.com/' + repo + '/commit/' + id
}
/** Números de tarefa citados num texto com a chave do projeto, sem repetir. */
export function citedTasks(text: string, key: string) {
  const found = text.matchAll(new RegExp('(?<![A-Za-z0-9])' + key + '-0*([1-9][0-9]{0,8})(?![0-9])', 'gi'))
  return [...new Set([...found].map((m) => Number(m[1])))]
}
function git(cwd: string, args: string[]) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim()
  } catch {
    throw new Refused('Não deu para ler o commit com git ' + args[0] + ' nesta pasta.')
  }
}
function repository(cwd: string) {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
    return /[:/]([^/:\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(remote)?.[1].toLowerCase()
  } catch {
    return undefined
  }
}

async function findProject(call: Call, wanted: string | undefined, cwd: string) {
  const projects = await call<Project[]>('list_projects', {})
  const repo = wanted ? undefined : repository(cwd)
  const found = wanted
    ? projects.filter((p) => p.id === wanted || p.key.toLowerCase() === wanted.toLowerCase())
    : repo
      ? projects.filter((p) => p.repo?.toLowerCase() === repo)
      : projects
  if (found.length === 1) return found[0]
  const keys = projects.map((p) => p.key).join(', ') || 'nenhum'
  throw new Refused(
    wanted ? `Projeto ${wanted} não encontrado. Projetos: ${keys}.` : `Informe --project. Projetos: ${keys}.`,
  )
}

async function findTask(call: Call, project: Project, ref: string): Promise<Pick<Task, 'id' | 'number'>> {
  if (/^[0-9a-f-]{36}$/i.test(ref)) {
    const { task } = await call<{ task: Task }>('get_task', { taskId: ref })
    return task
  }
  const number = Number(/^(?:[A-Za-z][A-Za-z0-9]*-)?(\d+)$/.exec(ref)?.[1])
  if (!number) throw new Refused('Tarefa inválida: ' + ref + '. Use a chave, como ' + project.key + '-12.')
  for (let offset = 0; ; offset += 200) {
    const page = await call<Task[]>('list_tasks', { projectId: project.id, limit: 200, offset })
    const task = page.find((t) => t.number === number)
    if (task) return task
    if (page.length < 200) throw new Refused(`Tarefa ${project.key}-${number} não encontrada.`)
  }
}

export async function cli(
  argv: string[],
  env: Env = process.env,
  print: (text: string) => void = console.log,
  cwd = process.cwd(),
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      project: { type: 'string' },
      task: { type: 'string' },
      json: { type: 'boolean' },
      short: { type: 'boolean' },
      analysis: { type: 'boolean' },
      detached: { type: 'boolean' },
      client: { type: 'string' },
      bind: { type: 'string' },
      pid: { type: 'string' },
      transcript: { type: 'string' },
    },
  })
  const command = argv[0] as (typeof commands)[number]
  if (command === 'help') {
    print(help)
    return 0
  }
  if (command === 'open') {
    // Só o formato do deep link passa adiante; o app valida de novo.
    const ref = positionals[0] ?? ''
    const task = /^([A-Za-z0-9]{2,8})-0*([1-9][0-9]{0,8})$/.exec(ref)
    const link = task
      ? `task/${task[1].toUpperCase()}-${task[2]}`
      : /^[A-Za-z0-9]{2,8}$/.test(ref)
        ? 'project/' + ref.toUpperCase()
        : undefined
    if (!link) throw new Refused('Informe a chave da tarefa (NEX-12) ou do projeto (NEX).')
    const url = 'nexo://' + link
    if (!env.NEXO_OPEN_DRY_RUN) execFileSync('/usr/bin/open', [url], { stdio: 'ignore', timeout: 10000 })
    print(values.json ? JSON.stringify({ url }) : 'Aberto: ' + url)
    return 0
  }
  if (command === 'hooks') {
    const action = positionals[0]
    if (action !== 'install' && action !== 'remove')
      throw new Refused('Use: nexo hooks install | remove [--client codex]')
    const codex = hookClient(values.client)
    const home = env.HOME || homedir()
    const file = codex
      ? join(env.CODEX_HOME || join(home, '.codex'), 'hooks.json')
      : join(home, '.claude', 'settings.json')
    const result =
      action === 'install' ? installHooks(file, hookCommand(undefined, codex)) : removeHooks(file)
    const name = codex ? 'Codex' : 'Claude Code'
    const review =
      codex && action === 'install' && result === 'updated' ? ' · aprove no Codex com /hooks' : ''
    print(values.json ? JSON.stringify({ file, result }) : `Hooks do ${name}: ${result} · ${file}${review}`)
    return 0
  }
  if (command === 'hook') {
    // Segunda tentativa de ligar a conversa, solta do hook que já respondeu.
    if (values.bind) {
      if (/^\d+$/.test(values.pid ?? ''))
        await bindLater(home, Number(values.pid), values.bind, values.transcript)
      return 0
    }
    const input = values.detached ? (env.NEXO_HOOK_INPUT ?? '') : readFileSync(0, 'utf8').slice(0, 65536)
    await hook(
      input,
      {
        connect: () => connect(env),
        repository,
        print,
        detach: detachSelf,
        transcript: readTranscript,
        bind: bindSelf,
        asks: () => asksProject(env.NEXO_HOME || home),
      },
      !!values.detached,
      !!hookClient(values.client),
    )
    return 0
  }
  const agent = values.agent || env.NEXO_AGENT
  if (!agent) throw new Refused('Informe --agent ou NEXO_AGENT.')
  const { call, close } = await connect(env)
  try {
    const taskRef = values.task
    const key =
      taskRef?.includes('-') && !/^[0-9a-f-]{36}$/i.test(taskRef) ? taskRef.split('-')[0] : undefined
    const project = await findProject(call, values.project || key || env.NEXO_PROJECT, cwd)
    const label = (number: number) => project.key + '-' + number
    const brief = (taskId?: string) =>
      call<Brief>('get_brief', { projectId: project.id, agent, ...(taskId && { taskId }) })
    if (command === 'brief') {
      const data = await brief(taskRef && (await findTask(call, project, taskRef)).id)
      if (values.json) print(JSON.stringify(data))
      else if (!data.task) print(`Sem tarefa elegível para ${agent} em ${project.key}.`)
      else {
        const t = data.task
        const steps = t.stepsTotal ? `${t.stepsDone}/${t.stepsTotal}` : ''
        if (values.short) print([t.key, steps, t.title].filter(Boolean).join(' · '))
        else
          print(
            [
              [t.key, stages[t.status], t.assignee || 'sem responsável'].join(' · '),
              t.title,
              steps && `Etapas ${steps}` + (t.nextStep ? ` · próxima: ${t.nextStep}` : ''),
              t.intervention && `Pedido: ${t.intervention}`,
              data.nextAction && `Ação sugerida: ${data.nextAction}`,
            ]
              .filter(Boolean)
              .join('\n'),
          )
      }
      return 0
    }
    // Em link, o alvo é uma URL do repositório ou um commit local já enviado ao GitHub.
    let linkUrl = ''
    let cited: number | undefined
    if (command === 'link') {
      const ref = positionals[0] || 'HEAD'
      if (/^https:\/\//.test(ref)) linkUrl = ref
      else {
        if (!project.repo) throw new Refused(`O projeto ${project.key} não tem repositório vinculado.`)
        if (!/^[A-Za-z0-9._\/~^-]{1,120}$/.test(ref) || ref.startsWith('-'))
          throw new Refused('Commit inválido: ' + ref.slice(0, 60))
        const sha = git(cwd, ['rev-parse', '--verify', ref + '^{commit}'])
        linkUrl = commitUrl(project.repo, sha)
        cited = citedTasks(git(cwd, ['log', '-1', '--format=%B', sha]), project.key)[0]
      }
    }
    // Sem --task, note e release valem para a tarefa que o agente está executando.
    let task: Pick<Task, 'id' | 'number'>
    if (taskRef) task = await findTask(call, project, taskRef)
    else if (cited) task = await findTask(call, project, String(cited))
    else {
      const current = (await brief()).task
      if (!current || current.status !== 'doing' || current.assignee !== agent || current.handoffPending)
        throw new Refused(`Sem tarefa em andamento para ${agent} em ${project.key}. Use --task.`)
      task = { id: current.id, number: Number(current.key.split('-').at(-1)) }
    }
    // O mesmo ID de conversa que o servidor stdio do agente lê do ambiente.
    const clientSessionId = detectClient(env).externalId
    if (command === 'note') {
      const text = positionals.join(' ')
      const body = (text === '-' ? readFileSync(0, 'utf8') : text).trim()
      if (!body) throw new Refused('Informe o texto da nota, ou - para ler a entrada padrão.')
      const note = await call<Note>('add_note', {
        taskId: task.id,
        author: agent,
        body,
        kind: values.analysis ? 'analysis' : 'comment',
        ...(clientSessionId && { clientSessionId }),
      })
      print(values.json ? JSON.stringify(note) : `Nota registrada em ${label(task.number)}.`)
      return 0
    }
    if (command === 'link') {
      const event = await call<{ kind: string; ref: string; url: string }>('github_link', {
        taskId: task.id,
        actor: agent,
        url: linkUrl,
      })
      print(
        values.json
          ? JSON.stringify({ ...event, task: label(task.number) })
          : `${event.ref} no rastro de ${label(task.number)}.`,
      )
      return 0
    }
    const released = await call<{ released: boolean }>('release_session', {
      taskId: task.id,
      agent,
      ...(clientSessionId && { clientSessionId }),
    })
    print(
      values.json
        ? JSON.stringify({ ...released, task: label(task.number) })
        : `Sessão de ${label(task.number)} liberada.`,
    )
    return 0
  } finally {
    await close()
  }
}

/** Ponto de entrada do processo: mensagem curta no erro e código de saída estável. */
export async function main(argv: string[]) {
  try {
    process.exitCode = await cli(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = error instanceof Offline ? 2 : 1
  }
}
