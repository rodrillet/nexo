#!/bin/bash
set -euo pipefail
umask 077
unset GITHUB_TOKEN GH_TOKEN NEXO_DATABASE_URL NEXO_SSH_HOST DATABASE_URL DEBUG PWDEBUG
cd "$(dirname "$0")/.."
work="$(mktemp -d /tmp/nexo-docker.XXXXXXXX)"
name=nexo-test-${work##*.}
port=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export DOCKER_HOST="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
export HOME="$work" NEXO_HOME="$work/config"
cleanup(){
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
sed -e "s/nexo-postgres/$name/g" -e "s/nexo-pgdata/$name-data/g" -e "s/55438/$port/g" scripts/install-db.sh > "$work/setup.sh"
bash "$work/setup.sh" --local
if bash "$work/setup.sh" --local; then exit 1; fi
mv "$work/config" "$work/old"
bash "$work/setup.sh" --local
cmp "$work/config/config.env" "$work/old/config.env"
node --input-type=module <<'JS'
import pg from 'pg'
import {parse} from 'dotenv'
import {readFileSync} from 'node:fs'
const {DATABASE_URL}=parse(readFileSync(process.env.NEXO_HOME+'/config.env'))
const c=new pg.Client({connectionString:DATABASE_URL})
await c.connect()
const {rows:[role]}=await c.query("SELECT current_database()='nexo' AND current_user='nexo_app' AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AS valid FROM pg_roles WHERE rolname=current_user")
if(!role?.valid) throw Error('Privilégios inesperados para a conta do aplicativo.')
await c.query('CREATE TABLE smoke_test (id int)')
await c.end()
JS

# An empty application home simulates a different Mac connecting to this
# disposable database. Keep the private installer configuration separate.
mkdir "$work/ui"
NEXO_HOME="$work/ui" node scripts/setup-test.mjs
