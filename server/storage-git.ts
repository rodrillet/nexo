import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, opendir, realpath, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fail } from './management.js'
import type { StorageItem } from './storage.js'

const caches = [
  '.next/cache',
  '.turbo/cache',
  'node_modules/.cache',
  'node_modules/.vite',
  '.parcel-cache',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
]
const run = promisify(execFile)
const env = () => ({
  PATH: '/usr/bin:/bin',
  HOME: homedir(),
  LC_ALL: 'C',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_ALLOW_PROTOCOL: '',
})
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await run(
    '/usr/bin/git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.untrackedCache=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'core.ignoreStat=false',
      ...args,
    ],
    { cwd, env: env(), timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
  )
  return stdout
}

const hash = (input: string) => createHash('sha256').update(input).digest('hex')
const safeName = (name: string) => !/[\u0000-\u001f\u007f]/.test(name)
const worktrees = () => join(homedir(), '.codex', 'worktrees')

async function directory(path: string) {
  const s = await lstat(path)
  if (!s.isDirectory() || s.uid !== process.getuid?.() || (await realpath(path)) !== path)
    throw Error('Diretório inválido.')
  return s
}

export async function inspectRoot(input: string) {
  if (!safeName(input) || !(input.startsWith('~/') || isAbsolute(input)))
    fail(400, 'Informe o caminho absoluto da pasta do repositório.')
  const path = resolve(input.startsWith('~/') ? join(homedir(), input.slice(2)) : input)
  try {
    await directory(path)
    await directory(join(path, '.git'))
    if (
      (await git(path, 'rev-parse', '--show-toplevel')).trimEnd() === path &&
      (await git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trimEnd() ===
        join(path, '.git')
    )
      return path
  } catch {
    /* Only real, owned main checkouts can be linked. */
  }
  fail(422, 'Selecione a pasta principal de um repositório Git local seu, sem links simbólicos.')
}

export async function createWorktree(root: string, branch: string) {
  const parent = join(worktrees(), branch.replaceAll('/', '-'))
  const path = join(parent, basename(root))
  try {
    await git(root, 'check-ref-format', '--branch', branch)
    await git(root, 'rev-parse', '--verify', 'HEAD')
    for (const dir of [join(homedir(), '.codex'), worktrees(), parent]) {
      try {
        await mkdir(dir, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      await directory(dir)
    }
    try {
      await lstat(path)
      fail(409, 'Já existe uma pasta para esta worktree.')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await git(root, 'worktree', 'add', '-b', branch, path, 'HEAD')
  } catch {
    fail(
      409,
      'Não foi possível criar a worktree. Confira o primeiro commit, a nova branch e a pasta de destino.',
    )
  }
}

type Tree = { path: string; head: string; branch: string | null; locked: boolean; prunable: boolean }
async function list(root: string): Promise<Tree[]> {
  const data = await git(root, 'worktree', 'list', '--porcelain', '-z')
  return data
    .split('\0\0')
    .filter(Boolean)
    .map((block) => {
      const fields = block.split('\0')
      const value = (key: string) => fields.find((x) => x.startsWith(key + ' '))?.slice(key.length + 1)
      const flag = (key: string) => fields.some((x) => x === key || x.startsWith(key + ' '))
      return {
        path: value('worktree') || '',
        head: value('HEAD') || '',
        branch: value('branch')?.replace(/^refs\/heads\//, '') || null,
        locked: flag('locked'),
        prunable: flag('prunable'),
      }
    })
}

function managed(root: string, path: string) {
  return (
    dirname(dirname(path)) === worktrees() &&
    basename(root) === basename(path) &&
    isAbsolute(path) &&
    resolve(path) === path &&
    safeName(path)
  )
}

async function integrated(root: string, tree: Tree) {
  const remoteHead = (
    await git(root, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD').catch(() => '')
  ).trim()
  const refs = remoteHead.startsWith('refs/remotes/origin/')
    ? [remoteHead]
    : ['refs/heads/main', 'refs/heads/master']
  for (const ref of refs) {
    const commit = await git(root, 'rev-parse', '--verify', ref).catch(() => '')
    if (!commit) continue
    if (ref === 'refs/heads/' + tree.branch) return false
    return git(root, 'merge-base', '--is-ancestor', tree.head, commit.trim()).then(
      () => true,
      () => false,
    )
  }
  return false
}

async function blocked(root: string, tree: Tree) {
  if (!tree.branch) return 'HEAD destacado. Revise a worktree no Git.'
  if (!(await integrated(root, tree))) return 'A integração na branch principal ainda não foi verificada.'
  const files = await git(tree.path, 'ls-files', '--stage', '-v', '-z')
  if (files.split('\0').some((line) => line && (!line.startsWith('H ') || line.startsWith('H 160000 '))))
    return 'Há submódulos ou arquivos com verificações Git desativadas.'
  const dirty = await git(
    tree.path,
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignored=traditional',
    '--ignore-submodules=none',
  )
  if (dirty) return 'Há alterações locais ou arquivos ignorados. Revise antes de limpar.'
  return null
}

export type Candidate = Omit<StorageItem, 'keep' | 'suggestion'> & { fingerprint: string }

async function measure(path: string) {
  const { stdout } = await run('/usr/bin/du', ['-skx', path], { env: env(), timeout: 15_000 })
  const bytes = Number.parseInt(stdout, 10) * 1024
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error('Tamanho inválido.')
  return bytes
}

async function inspectCache(tree: Tree, relative: string): Promise<Candidate | null> {
  const path = join(tree.path, relative)
  try {
    // Check the parent first. Never enter a symlinked node_modules or .next.
    if (dirname(path) !== tree.path) await directory(dirname(path))
    const stat = await directory(path)
    const bytes = await measure(path)
    const tracked = await git(tree.path, 'ls-files', '-z', '--', ':(icase,literal)' + relative)
    const nested = await run(
      '/usr/bin/find',
      [path, '-xdev', '(', '-iname', '.git', '-o', '-type', 'l', ')', '-print'],
      {
        env: env(),
        timeout: 15_000,
      },
    )
    const reason =
      tracked || nested.stdout ? 'Contém arquivos versionados, links ou um repositório Git.' : null
    return {
      id: hash('cache:' + path).slice(0, 24),
      kind: 'cache',
      name: relative,
      path,
      branch: tree.branch,
      main: false,
      bytes,
      modifiedAt: stat.mtime.toISOString(),
      reason,
      fingerprint: hash(
        JSON.stringify([tree.head, tree.branch, path, stat.dev, stat.ino, stat.ctimeMs, bytes]),
      ),
    }
  } catch {
    return null
  }
}

async function inspectTree(root: string, tree: Tree): Promise<Candidate[]> {
  const main = root === tree.path
  const item: Candidate = {
    id: hash('worktree:' + tree.path).slice(0, 24),
    kind: 'worktree',
    name: tree.branch || basename(tree.path),
    path: tree.path,
    branch: tree.branch,
    main,
    bytes: 0,
    modifiedAt: null,
    fingerprint: '',
    reason: null,
  }
  if (!main && !managed(root, tree.path)) item.reason = 'Fora da pasta de worktrees do Nexo e do Codex.'
  else if (tree.prunable) item.reason = 'Pasta indisponível. Confira o registro no Git.'
  else if (tree.locked) item.reason = 'Worktree bloqueada pelo Git.'
  if (item.reason) return [item]
  try {
    const stat = await directory(tree.path)
    if (!main) {
      const dot = await lstat(join(tree.path, '.git'))
      if (
        !dot.isFile() ||
        (await git(tree.path, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trimEnd() !==
          join(root, '.git') ||
        (await git(tree.path, 'rev-parse', '--show-toplevel')).trimEnd() !== tree.path ||
        (await git(tree.path, 'rev-parse', '--verify', 'HEAD')).trim() !== tree.head
      )
        throw Error('Worktree inválida.')
    }
    item.modifiedAt = stat.mtime.toISOString()
    const [size, found] = await Promise.all([
      measure(tree.path),
      Promise.all(caches.map((relative) => inspectCache(tree, relative))),
    ])
    const visible = found.filter((x) => x !== null)
    item.bytes = Math.max(0, size - visible.reduce((total, cache) => total + cache.bytes, 0))
    item.fingerprint = hash(JSON.stringify([tree, stat.dev, stat.ino, stat.ctimeMs, size]))
    item.reason = main ? 'Repositório principal.' : await blocked(root, tree)
    return [item, ...visible]
  } catch {
    item.reason = 'Não foi possível verificar esta worktree com segurança.'
    return [item]
  }
}

export async function scanStorage(root: string) {
  const trees = await list(root).catch(() =>
    fail(422, 'Não foi possível listar as worktrees deste repositório.'),
  )
  const items: Candidate[] = []
  for (const tree of trees) items.push(...(await inspectTree(root, tree)))
  return items
}

// Bind the preview to nested cache changes even if the total allocated size is unchanged.
export async function fingerprint(item: Candidate) {
  if (item.kind !== 'cache') return item.fingerprint
  const digest = createHash('sha256').update(item.fingerprint)
  const device = (await directory(item.path)).dev
  let count = 0
  async function visit(path: string) {
    const dir = await opendir(path)
    for await (const entry of dir) {
      if (++count > 100_000 || entry.name.toLowerCase() === '.git')
        fail(409, 'Cache muito grande ou com repositório aninhado. Revise manualmente.')
      const file = join(path, entry.name)
      const s = await lstat(file)
      if (s.dev !== device || s.uid !== process.getuid?.() || (!s.isDirectory() && !s.isFile()))
        fail(409, 'O cache inclui um link, arquivo especial ou item de outro proprietário.')
      digest.update(JSON.stringify([file, s.ino, s.size, s.ctimeMs, s.mtimeMs]))
      if (s.isDirectory()) await visit(file)
    }
  }
  await visit(item.path)
  return digest.digest('hex')
}

export async function removeItem(root: string, item: Candidate) {
  try {
    if (item.reason || item.main) throw Error('Item protegido.')
    if (item.kind === 'cache') {
      const trash = join(homedir(), '.Trash')
      try {
        await mkdir(trash, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      await directory(trash)
      await directory(item.path)
      await rename(item.path, join(trash, 'Nexo-' + basename(item.path) + '-' + randomUUID()))
    } else {
      if (!managed(root, item.path)) throw Error('Worktree externa.')
      // Other worktrees may have taken time to scan. Recheck this checkout
      // immediately before removal, including ignored files Git would discard.
      const tree = (await list(root)).find((x) => x.path === item.path)
      if (!tree) throw Error('Worktree ausente.')
      const [current] = await inspectTree(root, tree)
      if (current.reason || current.fingerprint !== item.fingerprint) throw Error('Worktree alterada.')
      await git(root, 'worktree', 'remove', item.path)
    }
  } catch {
    fail(
      409,
      item.kind === 'cache'
        ? 'O cache deve estar no mesmo volume da Lixeira e ser acessível pelo Nexo.'
        : 'O Git recusou a remoção. Confira a worktree e tente novamente.',
    )
  }
}
