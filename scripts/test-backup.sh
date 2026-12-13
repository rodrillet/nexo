#!/bin/bash
# Nunca usa a implantação da pessoa. A origem, a recuperação e o cron são descartáveis.
set -euo pipefail
umask 077
unset NEXO_DATABASE_URL NEXO_SSH_HOST COMPOSE_PROFILES NEXO_DOMAIN NEXO_RELEASE
cd "$(dirname "$0")/.."
endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
[[ "$endpoint" = unix://* ]] || { echo 'Use o Docker local.' >&2; exit 2; }
export DOCKER_HOST="$endpoint" DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
work="$(mktemp -d /tmp/nexo-backup.XXXXXXXX)"
export HOME="$work" NEXO_HOME="$work/config"
project="nexo-backup-test-$(openssl rand -hex 8)"
dir="$work/vps"
destination="$work/Volume de teste"
archive="$destination/$project"
mkdir "$dir" "$work/bin"
printf '%s\n' "$project" > "$dir/.managed"
cp deploy/backup.sh "$dir/backup.sh"
cat >"$dir/compose.yaml" <<'YAML'
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: nexo
      POSTGRES_PASSWORD: ${TEST_PASSWORD}
    ports: ["127.0.0.1::5432"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -d nexo -U postgres"]
      interval: 1s
      timeout: 3s
      retries: 30
YAML
printf 'TEST_PASSWORD=%s\n' "$(openssl rand -hex 32)" >"$dir/.env"
compose() {
  [[ "$project" =~ ^nexo-backup-test-[a-f0-9]{16}$ && "$(cat "$dir/.managed")" = "$project" ]] || return 2
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" "$@"
}
cleanup() {
  [[ "$work" =~ ^/tmp/nexo-backup\.[a-zA-Z0-9]{8}$ && ! -L "$work" ]] || return 2
  compose down -v || return 1
  rm -rf -- "$work"
}
trap cleanup EXIT
cat > "$work/bin/crontab" <<'FAKE'
#!/bin/bash
set -eu
case "$1" in
 -l) cat "$HOME/cron" ;;
 -) cat > "$HOME/cron" ;;
 *) exit 2 ;;
esac
FAKE
chmod 700 "$work/bin/crontab"
export PATH="$work/bin:$PATH"
[[ "$(command -v crontab)" = "$work/bin/crontab" ]]
echo '0 1 * * * /outro/sistema' > "$work/cron"
run_backup() { bash "$dir/backup.sh" "$@"; }
reject() { if run_backup "$@" >/dev/null 2>&1; then echo "Operação inesperada: $1" >&2; exit 1; fi; }
check_mode() {
  node -e "const s=require('node:fs').statSync(process.argv[1]); require('node:assert').equal(s.mode & 0o777,parseInt(process.argv[2],8))" "$1" "$2"
}
reject run
reject configure --keep 0
reject configure --destination relativa
run_backup configure --destination "$destination" --keep 2
check_mode "$dir/.backup/private.pem" 600
check_mode "$dir/.backup" 700
check_mode "$dir/.backup/config" 600
check_mode "$archive" 700
cp "$dir/.backup/private.pem" "$work/key"
run_backup configure
cmp "$work/key" "$dir/.backup/private.pem"
mv "$dir/.backup/private.pem" "$dir/.backup/private.old"
reject configure
[[ ! -e "$dir/.backup/private.pem" ]]
mv "$dir/.backup/private.old" "$dir/.backup/private.pem"
reject schedule 24:61
run_backup schedule 01:05
run_backup schedule 03:08
[[ $(wc -l <"$work/cron") -eq 2 ]]
grep -Fq "8 3 * * * /bin/bash '$(cd "$dir" && pwd -P)/backup.sh' run # nexo-backup-$project" "$work/cron"
run_backup unschedule
[[ "$(cat "$work/cron")" = '0 1 * * * /outro/sistema' ]]

compose up -d --wait --wait-timeout 60 postgres
export TEST_DB_PORT
TEST_DB_PORT="$(compose port postgres 5432 | cut -d: -f2)"
export TEST_DB_PASSWORD
TEST_DB_PASSWORD="$(openssl rand -hex 32)"
compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d nexo <<SQL
CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$TEST_DB_PASSWORD';
GRANT USAGE, CREATE ON SCHEMA public TO nexo_app;
SQL
monitor() {
  node --import tsx --input-type=module - "$1" <<'JS'
import assert from 'node:assert/strict'
import {database} from './server/connection.ts'
import {health} from './server/health.ts'
import {adminActions} from './server/admin-tools.ts'
const stage=process.argv[2]
const db=await database({DATABASE_URL:'postgresql://nexo_app:'+process.env.TEST_DB_PASSWORD+'@127.0.0.1:'+process.env.TEST_DB_PORT+'/nexo'})
try {
  const {backup}=await health(db)
  const live=await adminActions.system_health.run(db.store,{})
  assert.deepEqual(backup,live.backup)
  if(stage==='init'){
    assert.equal(backup,null)
    const p=await db.store.createProject({key:'TEST',name:'Backup em teste'})
    await db.store.createTask({projectId:p.id,title:'Tarefa preservada',description:'Conteúdo particular'})
  } else {
    assert.equal(backup.lastAttemptOk,stage==='ok')
    assert.ok(backup.bytes>0)
    assert.ok(Date.parse(backup.validAt)<=Date.parse(backup.checkedAt))
    assert.equal((await db.store.listProjects()).length,1)
  }
}finally{await db.close()}
JS
}
monitor init
touch "$archive/arquivo-particular.nexo.cms"
run_backup run
monitor ok
copies=("$archive"/*Z-*.nexo.cms)
[[ ${#copies[@]} = 1 ]]
first="${copies[0]}"
check_mode "$first" 600
if grep -aq 'PGDMP' "$first"; then exit 1;fi
run_backup verify "$first"
cp "$first" "$work/bad"
node -e "const f=require('node:fs'),p=process.argv[1],b=f.readFileSync(p);b[Math.floor(b.length/2)]^=1;f.writeFileSync(p,b)" "$work/bad"
reject verify "$work/bad"
reject extract "$work/bad" "$work/failed.dump"
[[ ! -e "$work/failed.dump" ]]
run_backup extract "$first" "$work/recovered.dump"
reject extract "$first" "$work/recovered.dump"
check_mode "$work/recovered.dump" 600
compose exec -T postgres pg_restore --no-owner --no-privileges --file=- <"$work/recovered.dump" >"$work/restore.sql"
grep -q 'Tarefa preservada' "$work/restore.sql"
run_backup run
copies=("$archive"/*Z-*.nexo.cms)
[[ ${#copies[@]} = 2 ]]
run_backup configure --keep 1
mv "$archive" "$archive-offline"
reject run
monitor failed
mv "$archive-offline" "$archive"
[[ -e "$first" ]]
run_backup run
monitor ok
copies=("$archive"/*Z-*.nexo.cms)
[[ ${#copies[@]} = 1 && ! -e "$first" && -e "$archive/arquivo-particular.nexo.cms" ]]
[[ -z "$(docker ps -aq --filter "label=nexo.verify=$project")" ]]
echo 'Testes aprovados de agenda, permissões, criptografia, corrupção, restauração isolada, retenção e monitor.'
