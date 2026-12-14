#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in initdb pg_ctl createdb node; do
  if ! command -v "$tool" >/dev/null; then
    printf 'Ferramenta ausente no PATH: %s\n' "$tool" >&2
    exit 1
  fi
done

# O diretório curto e privado mantém o socket dentro do limite do macOS.
umask 077
work=$(mktemp -d /tmp/nexo-tests.XXXXXXXX)
readonly work
cleanup() {
  local result=$?
  trap - EXIT
  trap '' INT TERM HUP
  if [[ -f "$work/data/postmaster.pid" ]]; then
    if ! pg_ctl -D "$work/data" -m fast -w stop >/dev/null; then
      printf 'Falha ao encerrar o PostgreSQL de teste. Arquivos preservados em %s\n' "$work" >&2
      exit 1
    fi
  fi
  if [[ "$work" == /tmp/nexo-tests.???????? && ! -L "$work" ]]; then
    rm -rf -- "$work"
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE
export PGHOST="$work" PGPORT=55792 PGUSER=nexo_test PGDATABASE=postgres
initdb -D "$work/data" --username="$PGUSER" --locale=C --encoding=UTF8 \
  --auth-local=trust --auth-host=reject --no-sync >/dev/null
if ! pg_ctl -D "$work/data" -l "$work/postgres.log" \
  -o "-h '' -p $PGPORT -k $work" -w start >/dev/null; then
  cat "$work/postgres.log" >&2
  exit 1
fi

# Os canais LISTEN/NOTIFY pertencem ao banco. Separe as duas suítes paralelas.
createdb --maintenance-db=postgres nexo_mcp
export NEXO_TEST_DATABASE_URL="postgresql://$PGUSER@localhost:$PGPORT/postgres?host=$work"
export NEXO_MCP_TEST_URL="postgresql://$PGUSER@localhost:$PGPORT/nexo_mcp?host=$work"
export NEXO_SSH_HOST='' NEXO_DATABASE_URL="$NEXO_TEST_DATABASE_URL" NEXO_HOME="$work/home"
if [[ "${1:-}" = "bench" ]]; then
  node --import tsx scripts/benchmark.mjs
elif [[ "${1:-}" = "ui" ]]; then
  node --import tsx scripts/example.mjs
  node scripts/ui-test.mjs "${@:2}"
else
  node --import tsx --test ${NEXO_TEST_COVERAGE:+--experimental-test-coverage} ${NEXO_TEST_FILES:-tests/*.test.ts}
fi
