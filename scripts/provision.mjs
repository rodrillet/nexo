// Initial provisioning, never used by the running app. Only creates an unused role and database.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash, createHmac, pbkdf2Sync } from 'node:crypto'
import { spawnSync } from 'node:child_process'
const dir = join(homedir(), 'Library/Application Support/Nexo')
const file = join(dir, 'config.env')
const host = process.argv[2]
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(host || '')) throw Error('Informe o alias SSH do servidor.')
if (existsSync(file)) throw Error('Configuração existente. Não foi alterada.')
mkdirSync(dir, { recursive: true, mode: 0o700 })
const password = randomBytes(36).toString('hex')
const salt = randomBytes(16)
const key = pbkdf2Sync(password, salt, 4096, 32, 'sha256')
const mac = (msg) => createHmac('sha256', key).update(msg).digest()
const stored = createHash('sha256').update(mac('Client Key')).digest('base64')
const verifier =
  'SCRAM-SHA-256$4096:' + salt.toString('base64') + '$' + stored + ':' + mac('Server Key').toString('base64')
const sql = `
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_database WHERE datname='nexo') OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='nexo_app') THEN
   RAISE EXCEPTION 'O banco ou usuário já existe.';
 END IF;
END $$;
CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${verifier}';
CREATE DATABASE nexo OWNER nexo_app TEMPLATE template0 ENCODING 'UTF8';
REVOKE ALL ON DATABASE nexo FROM PUBLIC;
`
const result = spawnSync(
  '/usr/bin/ssh',
  ['-oBatchMode=yes', '-oConnectTimeout=10', host, 'runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -q'],
  { input: sql, encoding: 'utf8' },
)
if (result.status !== 0) {
  console.error('Falha no provisionamento.', result.stderr?.replaceAll(verifier, '[oculto]'))
  process.exit(1)
}
writeFileSync(
  file,
  'NEXO_SSH_HOST=' + host + '\nDATABASE_URL=postgresql://nexo_app:' + password + '@127.0.0.1:5432/nexo\n',
  { mode: 0o600, flag: 'wx' },
)
console.log('Banco nexo criado. Configuração local salva com permissão 0600.')
