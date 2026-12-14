import { build } from 'esbuild'
import { mkdirSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const out = 'dist/public/'
mkdirSync(out, { recursive: true })
const copy = (from, to) => copyFileSync(from, out + to)
// package.json é a fonte da versão. Arquivos que não importam módulos JS precisam repeti-la:
// o build falha se divergirem, em vez de publicar versões trocadas.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const pinned = {
  'macos/Info.plist': /CFBundleShortVersionString<\/key><string>([^<]+)</,
  'scripts/install.sh': /^version=(.+)$/m,
}
for (const [file, pattern] of Object.entries(pinned)) {
  const found = readFileSync(file, 'utf8').match(pattern)?.[1]
  if (found !== version) throw Error(`${file} declara ${found}, mas package.json está em ${version}.`)
}
await build({
  entryPoints: ['server/server.ts', 'server/mcp.ts', 'server/remote.ts'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  external: ['pg-native'],
  format: 'cjs',
  minify: true,
  legalComments: 'inline',
})
if (process.argv.includes('--backend')) process.exit(0)
copy('scripts/install-db.sh', 'install-db.sh')
copy('web/index.html', 'index.html')
copy('macos/mark.svg', 'mark.svg')
for (const family of ['geist', 'geist-mono'])
  copy(
    'node_modules/@fontsource-variable/' + family + '/files/' + family + '-latin-wght-normal.woff2',
    family + '.woff2',
  )
for (const logo of [
  'claude-color',
  'gemini-color',
  'antigravity-color',
  'codex-color',
  'openai',
  'cursor',
  'githubcopilot',
  'grokbot',
  'grok',
  'mcp',
])
  copy('node_modules/@lobehub/icons-static-svg/icons/' + logo + '.svg', logo + '.svg')
const notices = readFileSync('docs/THIRD_PARTY_NOTICES.txt', 'utf8')
const reviewed = new Set(notices.split(/\r?\n/))
const licenses = [readFileSync('LICENSE', 'utf8'), notices]
for (const [pkg, info] of Object.entries(JSON.parse(readFileSync('package-lock.json')).packages)) {
  if (!pkg || info.dev || !existsSync(pkg)) continue
  const id = pkg.split('node_modules/').at(-1) + '@' + info.version
  const file = ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'License', 'license', 'OFL.txt']
    .map((n) => pkg + '/' + n)
    .find(existsSync)
  if (file) licenses.push(id + '\n' + readFileSync(file, 'utf8'))
  else if (!reviewed.has(id)) throw Error('Falta o aviso de licença de ' + id)
}
writeFileSync(out + 'licenses.txt', licenses.join('\n\n'))
const web = await build({
  entryPoints: ['web/app.tsx', 'web/guest.tsx'],
  bundle: true,
  target: ['safari16.5', 'chrome116'],
  outdir: out,
  minify: true,
  external: ['*.woff2'],
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'inline',
  metafile: true,
})
// Orçamento do bundle da interface. react-dom ocupa metade; divisão em chunks
// economizaria pouco num app servido em localhost, então só barramos o crescimento.
const budget = { 'app.js': 480 * 1024, 'guest.js': 260 * 1024 }
for (const [file, info] of Object.entries(web.metafile.outputs)) {
  const name = file.split('/').at(-1)
  if (!(name in budget)) continue
  if (info.bytes > budget[name])
    throw Error(
      `${name} tem ${(info.bytes / 1024).toFixed(0)} KB, acima do limite de ${budget[name] / 1024} KB.`,
    )
}

copy('web/guest.html', 'guest.html')
copy('scripts/install-vps.sh', 'install-vps.sh')
// O diretório de implantação pode conter dados locais. Copie apenas o pacote público.
mkdirSync(out + 'deploy/public', { recursive: true })
for (const name of ['compose.yaml', 'Caddyfile', 'init.sql', 'provision.sh', 'backup.sh'])
  copy('deploy/' + name, 'deploy/' + name)
copy('dist/remote.cjs', 'deploy/remote.cjs')
copy('LICENSE', 'deploy/Nexo-LICENSE.txt')
for (const name of ['guest.html', 'guest.js', 'guest.css', 'mark.svg', 'geist.woff2', 'licenses.txt'])
  copy(out + name, 'deploy/public/' + name)
