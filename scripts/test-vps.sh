#!/bin/bash
# Simula a VPS somente em um projeto Compose descartável no Docker local.
set -euo pipefail
umask 077
unset GITHUB_TOKEN GH_TOKEN NEXO_DATABASE_URL NEXO_SSH_HOST DATABASE_URL DEBUG PWDEBUG COMPOSE_PROFILES NEXO_DOMAIN NEXO_RELEASE
cd "$(dirname "$0")/.."
[[ -s dist/public/deploy/remote.cjs ]] || { echo 'Compile o aplicativo primeiro.' >&2;exit 2; }
endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
[[ "$endpoint" == unix://* ]] || { echo 'O teste requer um Docker local.' >&2;exit 2; }
work="$(mktemp -d /tmp/.test-vps.XXXXXXXX)"
project="nexo-test-$(openssl rand -hex 8)"
export NEXO_HOME="$work/mac" NEXO_DEPLOY_DIR="$work/server" NEXO_COMPOSE_PROJECT="$project"
read -r NEXO_DB_PORT NEXO_HTTP_PORT test_https < <(node --input-type=module <<'JS'
import {createServer} from 'node:net'
import {once} from 'node:events'
const ports = [createServer(), createServer(), createServer()]
await Promise.all(ports.map(s=>once(s.listen(0,'127.0.0.1'),'listening')))
console.log(...ports.map(s=>s.address().port))
ports.forEach(s=>s.close())
JS
)
export NEXO_DB_PORT NEXO_HTTP_PORT
compose_test() {
  [[ "$project" =~ ^nexo-test-[a-f0-9]{16}$ && -f "$work/server/.managed" && "$(cat "$work/server/.managed")" == "$project" ]] || return 2
  docker compose -p "$project" --env-file "$work/server/.env" -f "$work/server/compose.yaml" "$@"
}
cleanup_vps() {
  if [[ -f "$work/server/.env" ]]; then
    compose_test --profile tls down -v --remove-orphans || return 1
  fi
  [[ "$work" =~ ^/tmp/\.test-vps\.[a-zA-Z0-9]{8}$ ]] || return 2
  if [[ "${isolated:-}" == yes ]]; then
    docker run --rm --network=none -v "$work:/stage" node:24-bookworm-slim sh -ec '
      if [ -f /stage/server/.managed ] && [ "$(cat /stage/server/.managed)" = "$1" ]; then rm -rf /stage/server; fi' sh "$project"
  fi
  rm -rf -- "$work"
}
trap cleanup_vps EXIT
# No Colima, /tmp da VM e /tmp do Mac são sistemas de arquivos distintos.
# Espelhe só o diretório descartável quando necessário, antes de subir o Compose.
touch "$work/local"
isolated="$(docker run --rm --network=none -v "$work:/stage:ro" node:24-bookworm-slim sh -ec 'if [ -f /stage/local ];then echo no;else echo yes;fi')"
cp -R dist/public/deploy "$work/deploy"
if [[ "$isolated" == yes ]]; then
  mirror_vps() {
    COPYFILE_DISABLE=1 tar --no-xattrs -C "$NEXO_DEPLOY_DIR" -cf - . |
      docker run --rm -i --network=none -v "$NEXO_DEPLOY_DIR:/stage" node:24-bookworm-slim sh -ec 'chmod 700 /stage; tar -C /stage -xf -'
  }
  export -f mirror_vps
  sed 's/^compose config -q /mirror_vps; compose config -q /' dist/public/deploy/provision.sh > "$work/deploy/provision.sh"
fi
# Substitua o transporte por um subprocesso local sem abrir uma conexão SSH.
fake_ssh() {
  [[ "${5:-}" == teste-vps && ( "${6:-}" == 'set -eu;'*' - existing' || "${6:-}" == 'set -eu;'*' mcp.example.org existing' ) ]] || return 2
  bash -c "$6"
}
export -f fake_ssh
sed 's|/usr/bin/ssh |fake_ssh |' dist/public/install-vps.sh > "$work/install.sh"
if grep -q /usr/bin/ssh "$work/install.sh"; then exit 2;fi
url="http://127.0.0.1:$NEXO_HTTP_PORT"
status_vps() { curl -s --noproxy '*' --max-time 4 -o /dev/null -w '%{http_code}' "$@"; }
check_vps() {
  for ((i=0;i<55;i++)); do
    if [[ "$(status_vps "$url/healthz")" == "$1" ]];then return 0;fi
    sleep 1
  done
  echo 'O estado do serviço não mudou no prazo esperado.' >&2;return 1
}
bash "$work/install.sh" teste-vps
cp "$work/server/.secrets/db_app" "$work/key"
cp "$NEXO_HOME/config.env" "$work/first"
check_vps 200
[[ "$(status_vps -X POST "$url/mcp")" == 401 ]]
[[ "$(status_vps -X POST "$url/github/webhook")" == 404 ]]
[[ "$(status_vps -H 'Host: invalid.local' "$url/mcp")" == 403 ]]
[[ "$(status_vps "$url/guest/")" == 200 ]]
[[ "$(status_vps "$url/guest/guest.js")" == 200 ]]
[[ "$(status_vps "$url/guest/licenses.txt")" == 200 ]]
[[ "$(status_vps "$url/api/init")" == 403 ]]
[[ "$(status_vps -H 'Origin: https://example.org' "$url/mcp")" == 403 ]]
[[ "$(status_vps -H 'Content-Type: application/json' -X POST "$url/guest/login")" == 401 ]]
compose_test --profile tls run --rm --no-deps -e NEXO_DOMAIN=mcp.example.org caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
node --import tsx scripts/vps-test.mjs
bash "$work/install.sh" teste-vps
cmp "$work/key" "$work/server/.secrets/db_app"
cmp "$work/first" "$NEXO_HOME/config.env"
cmp "$work/first" "$NEXO_HOME/profiles/"*.env
[[ "$(compose_test exec -T postgres psql -XAt -U postgres -d nexo -c 'SELECT count(*) FROM nexo_projects')" == 2 ]]
compose_test exec -T postgres pg_dump -U postgres -d nexo -Fc > "$work/nexo.dump"
compose_test exec -T postgres createdb -U postgres restauracao
compose_test exec -T postgres pg_restore -U postgres -d restauracao --exit-on-error --single-transaction < "$work/nexo.dump"
[[ "$(compose_test exec -T postgres psql -XAt -U postgres -d restauracao -c 'SELECT count(*) FROM nexo_projects')" == 2 ]]
compose_test stop redis
check_vps 503
[[ "$(status_vps -X POST "$url/mcp")" == 503 ]]
[[ "$(compose_test exec -T postgres psql -XAt -U postgres -d nexo -c 'SELECT redis_online FROM nexo_service_health')" == f ]]
compose_test start redis
check_vps 200
# A autoridade certificadora do teste vive apenas dentro do contêiner.
sed -e '/"80:80"/d' -e "s/\"443:443\"/\"127.0.0.1:$test_https:443\"/" dist/public/deploy/compose.yaml > "$work/deploy/compose.yaml"
awk 'NR==1{print; print "\ttls internal";next}1' dist/public/deploy/Caddyfile > "$work/deploy/Caddyfile"
grep -Fq "\"127.0.0.1:$test_https:443\"" "$work/deploy/compose.yaml"
grep -q 'tls internal' "$work/deploy/Caddyfile"
if grep -Eq '"(80:80|443:443)"' "$work/deploy/compose.yaml";then exit 2;fi
# Ative o webhook com credenciais descartáveis. A atualização preserva o arquivo.
target_id="$(compose_test exec -T postgres psql -XqAt -U postgres -d nexo -c "UPDATE nexo_projects SET repo='org/repo' WHERE key='VPS' RETURNING id")"
node --input-type=module - "$work" "$target_id" <<'JS'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {writeFileSync,renameSync} from 'node:fs'
const [work,projectId]=process.argv.slice(2)
const secret=randomBytes(32).toString('hex')
const target={projectId,repositoryId:321,repo:'org/repo',secret}
const file=work+'/server/.secrets/github_webhooks.json'
writeFileSync(file+'.new',JSON.stringify([target]),{flag:'wx'})
renameSync(file+'.new',file)
const data={repository:{id:321,full_name:target.repo},ref:'refs/heads/main',
  commits:[{id:'a'.repeat(40),author:{name:'Maia'},timestamp:new Date().toISOString(),message:'VPS-1 Teste'}]}
const body=JSON.stringify(data)
writeFileSync(work+'/push',body)
writeFileSync(work+'/headers',[
  'Content-Type: application/json',
  'X-GitHub-Event: push',
  'X-GitHub-Delivery: '+randomUUID(),
  'X-Hub-Signature-256: sha256='+createHmac('sha256',secret).update(body).digest('hex')
].join('\n')+'\n')
JS
bash "$work/install.sh" teste-vps --domain mcp.example.org
compose_test exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$work/ca.pem"
https_status() {
  local path="$1"
  shift
  status_vps "$@" --connect-to "mcp.example.org:443:127.0.0.1:$test_https" --cacert "$work/ca.pem" "https://mcp.example.org/$path"
}
[[ "$(https_status guest/)" == 200 ]]
[[ "$(https_status mcp)" == 401 ]]
[[ "$(https_status github/webhook)" == 405 ]]
for attempt in 1 2; do
  [[ "$(https_status github/webhook -H "@$work/headers" --data-binary "@$work/push")" == 204 ]]
done
[[ "$(compose_test exec -T postgres psql -XAt -U postgres -d nexo -c "SELECT count(*) FROM nexo_github_events WHERE kind='commit'")" == 1 ]]
[[ "$(https_status healthz)" == 404 ]]
[[ "$(https_status api/init)" == 404 ]]
bash "$work/install.sh" teste-vps
check_vps 200
[[ -z "$(compose_test --profile tls ps --status running -q caddy)" ]]
echo 'VPS validada com PostgreSQL, Redis, MCP, convidados, restauração, webhook assinado e HTTPS privado do Caddy.'
