import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Liga a conversa do cliente ao servidor stdio do Nexo que ela usa.
 *
 * O servidor só conhece o ID da conversa pelo ambiente em que nasceu. Isso falha
 * quando o cliente não repassa a variável (Codex) e quando a conversa muda dentro
 * do mesmo processo (`/clear` e `/resume` no Claude Code). O hook SessionStart
 * sempre recebe o ID atual: ele acha o servidor stdio que é filho do mesmo cliente
 * e grava o ID num arquivo com o PID desse servidor, que o servidor lê a cada escrita.
 */
const valid = /^[\w.:-]{1,256}$/
const folder = (home: string) => join(home, 'conversations')

export type Proc = { pid: number; ppid: number; started: number; command: string }

/** Processos vivos, com o início estimado pelo tempo decorrido. */
export function processes(now = Date.now()): Proc[] {
  let out = ''
  try {
    out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,etime=,command='], {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 16 * 1024 * 1024,
    })
  } catch {
    return []
  }
  return out.split('\n').flatMap((line) => {
    // etime vem como [[dias-]horas:]minutos:segundos.
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line)
    if (!m) return []
    const seconds = ((Number(m[3] ?? 0) * 24 + Number(m[4] ?? 0)) * 60 + Number(m[5])) * 60 + Number(m[6])
    return [{ pid: Number(m[1]), ppid: Number(m[2]), started: now - seconds * 1000, command: m[7] }]
  })
}

/**
 * Servidores stdio do Nexo abertos pelo cliente que disparou o hook. O cliente é o
 * ancestral mais próximo do hook com o nome esperado; assim um Codex aberto de dentro
 * do Claude Code não alcança o servidor do Claude Code.
 */
export function servers(list: Proc[], from: number, client: 'claude' | 'codex', script: string) {
  const byPid = new Map(list.map((p) => [p.pid, p]))
  let owner: Proc | undefined
  for (let p = byPid.get(byPid.get(from)?.ppid ?? 0), i = 0; p && p.pid > 1 && i < 8; i++) {
    // Só o executável conta: argumentos podem citar o outro cliente.
    if (p.command.split(/\s+/).slice(0, 2).join(' ').toLowerCase().includes(client)) {
      owner = p
      break
    }
    p = byPid.get(p.ppid)
  }
  if (!owner) return { owner: undefined, found: [] as Proc[] }
  return { owner: owner.pid, found: children(list, owner.pid, script) }
}

/** Servidores stdio deste mesmo Nexo (mesmo arquivo do hook) abertos pelo processo `owner`. */
function children(list: Proc[], owner: number, script: string) {
  return list.filter((p) => p.ppid === owner && p.command.trimEnd().endsWith(' ' + script))
}

/** Grava o ID da conversa para cada servidor e tira os arquivos de processos que já saíram. */
export function bind(home: string, pids: number[], sessionId: string) {
  if (!valid.test(sessionId) || !pids.length) return
  const dir = folder(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(dir)) {
    if (!/^\d+$/.test(name)) continue
    try {
      process.kill(Number(name), 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(dir, name), { force: true })
    }
  }
  for (const pid of pids) {
    const file = join(dir, String(pid))
    writeFileSync(file + '.tmp', sessionId, { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
}

/**
 * ID que o hook gravou para este servidor. Um arquivo anterior ao início do processo
 * é de outro processo que teve o mesmo PID e não vale.
 */
export function bound(home: string, pid = process.pid, since = Date.now() - process.uptime() * 1000) {
  try {
    const file = join(folder(home), String(pid))
    if (statSync(file).mtimeMs < since - 2000) return undefined
    const id = readFileSync(file, 'utf8').trim()
    return valid.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

/**
 * Chamado pelo hook SessionStart. Devolve o dono (PID do cliente) e os servidores
 * ligados; `stale` diz se algum deles nasceu antes do mcp.cjs instalado hoje.
 */
export function bindConversation(
  home: string,
  sessionId: string,
  client: 'claude' | 'codex',
  script = process.argv[1],
  list = processes(),
  from = process.pid,
) {
  const { owner, found } = servers(list, from, client, script)
  bind(
    home,
    found.map((p) => p.pid),
    sessionId,
  )
  let installed = 0
  try {
    installed = statSync(script).mtimeMs
  } catch {
    /* Sem o arquivo não há como comparar. */
  }
  return { owner, bound: found.length, stale: found.some((p) => p.started < installed - 60_000) }
}

/**
 * O cliente pode disparar o hook antes de abrir o servidor MCP. Este laço, em
 * processo solto, espera o servidor aparecer como filho do cliente e então o liga.
 */
export async function bindLater(
  home: string,
  owner: number,
  sessionId: string,
  script = process.argv[1],
  tries = 15,
) {
  for (let i = 0; i < tries; i++) {
    await new Promise((done) => setTimeout(done, 1000))
    const found = children(processes(), owner, script)
    if (found.length)
      return bind(
        home,
        found.map((p) => p.pid),
        sessionId,
      )
    try {
      process.kill(owner, 0)
    } catch {
      return
    }
  }
}
