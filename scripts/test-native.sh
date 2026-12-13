#!/bin/bash
# PostgreSQL nativo real em HOME e porta descartáveis. Não instala dependências.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset GITHUB_TOKEN GH_TOKEN NEXO_DATABASE_URL NEXO_SSH_HOST DATABASE_URL DEBUG PWDEBUG
work="$(mktemp -d /tmp/nexo-native.XXXXXXXX)"
export HOME="$work" NEXO_HOME="$work/config" NEXO_DISABLE_GITHUB=1 NEXO_MCP_PORT=0
export NEXO_TEST_PORT
NEXO_TEST_PORT=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
db="$work/.local/share/nexo-postgres"
installer="$work/public/install-db.sh"
mkdir -p "$work/public"
sed "s/55437/$NEXO_TEST_PORT/g" scripts/install-db.sh > "$installer"
cleanup() {
  if [[ -f "$db/data/postmaster.pid" ]]; then
    bash "$installer" --stop-native || { echo "Confira o PostgreSQL de teste em $db." >&2; exit 1; }
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
reject() { if bash "$installer" "$@" >/dev/null 2>&1; then echo "Deveria recusar: $*" >&2; exit 1; fi; }
reject --start-native
mkdir -p "$db"
echo preservado > "$db/outro"
reject --native
[[ "$(cat "$db/outro")" == preservado ]]
mv "$db" "$work/outro"
# A libpq deve ignorar destinos herdados de outros projetos.
PGHOSTADDR=192.0.2.1 PGSERVICE=inexistente bash "$installer" --native > "$work/log"
reject --native
NEXO_HOME="$work/profile" bash "$installer" --native >> "$work/log"
cmp "$work/config/config.env" "$work/profile/config.env"
if grep -Eq '[a-f0-9]{64}' "$work/log"; then echo 'Credencial registrada no log.' >&2; exit 1; fi
bash "$installer" --stop-native
bash "$installer" --start-native & first=$!
bash "$installer" --start-native & second=$!
wait "$first"
wait "$second"
node scripts/test-native.mjs "$@"
