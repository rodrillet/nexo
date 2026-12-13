#!/bin/bash
# Execute no Mac. Cada opção guarda os dados em uma instalação separada.
set -euo pipefail
umask 077
target=${1:---local}
home=${NEXO_HOME:-"$HOME/Library/Application Support/Nexo"}
dest="$home/config.env"

native_postgres() {
  # A configuração temporária criada pelo assistente não pode conter o cluster.
  local dir="$HOME/.local/share/nexo-postgres" port=55437 major="" bin="" candidate version
  local install="${1:-}" tmp='' stage='' password admin
  export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
  unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGDATA PGPORT PGUSER
  unset PGDATABASE PGSSLMODE PGREQUIREAUTH PGCHANNELBINDING PGSYSCONFDIR
  if [[ "$EUID" == 0 || "$HOME" != /* || "$HOME" == / || -L "$dir" ]]; then
    echo "Use sua conta local e uma pasta de dados própria do Nexo." >&2; exit 4
  fi
  if [[ -e "$dir" ]]; then
    if [[ ! -O "$dir" || -L "$dir/data" || ! -s "$dir/data/PG_VERSION" ||
          ! -f "$dir/.managed" || "$(cat "$dir/.managed")" != nexo-native-v1 ]]; then
      echo "Pasta de dados incompleta ou não gerenciada. Nada foi alterado." >&2; exit 5
    fi
    major=$(cat "$dir/data/PG_VERSION")
    [[ "$major" =~ ^(15|16|17|18)$ ]] || { echo 'Versão de PostgreSQL incompatível.' >&2; exit 5; }
  elif [[ "$target" != --native ]]; then
    echo "Banco local ausente. Restaure o backup ou instale pelo Nexo." >&2; exit 5
  fi
  # Nunca inicie um cluster antigo com binários de outra versão principal.
  for candidate in "$(dirname "$(command -v pg_ctl || echo /missing/pg_ctl)")" \
      /{opt/homebrew,usr/local}/opt/postgresql@{17,18,16,15}/bin /Applications/Postgres.app/Contents/Versions/*/bin; do
    [[ -x "$candidate/pg_ctl" && -x "$candidate/psql" && -x "$candidate/initdb" && -x "$candidate/postgres" ]] || continue
    version=$("$candidate/pg_ctl" --version | awk '{print $3}' | cut -d. -f1)
    if [[ "$version" =~ ^(15|16|17|18)$ && ( -z "$major" || "$major" == "$version" ) ]]; then
      bin="$candidate"; break
    fi
  done
  if [[ -z "$bin" && "$install" == --install-postgres && ( -z "$major" || "$major" == 17 ) ]] && command -v brew >/dev/null; then
    brew install postgresql@17 >&2
    bin="$(brew --prefix postgresql@17)/bin"
  fi
  if [[ -z "$bin" ]]; then
    echo "Instale PostgreSQL ${major:-17} (brew install postgresql@${major:-17}) ou escolha Docker no Nexo." >&2; exit 6
  fi

  mkdir -p "$(dirname "$dir")"
  # O app e vários clientes MCP podem abrir ao mesmo tempo após um reinício.
  local attempts=0
  until mkdir "$dir.lock" 2>/dev/null; do
    if (( ++attempts >= 250 )); then
      echo "Banco local ocupado. Confira se existe uma instalação em andamento." >&2; exit 7
    fi
    sleep 0.1
  done
  trap 'if [[ -n "$tmp" ]]; then rm -f -- "$tmp"; fi; if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi; rmdir "$dir.lock"' EXIT
  if [[ -z "$major" ]]; then
    [[ ! -e "$dir" && ! -L "$dir" ]] || { echo "Instalação já concluída. Tente novamente." >&2; exit 7; }
    stage=$(mktemp -d "$dir.XXXXXXXX")
    admin=$(openssl rand -hex 32)
    password=$(openssl rand -hex 32)
    printf '%s\n' "$admin" > "$stage/init-password"
    printf '127.0.0.1:%s:*:nexo_admin:%s\n127.0.0.1:%s:nexo:nexo_app:%s\n' "$port" "$admin" "$port" "$password" > "$stage/pgpass"
    "$bin/initdb" -D "$stage/data" --locale=C --encoding=UTF8 -U nexo_admin \
      --auth=scram-sha-256 --pwfile="$stage/init-password" >/dev/null
    rm -f -- "$stage/init-password"
    cat >> "$stage/data/postgresql.conf" <<CONF
listen_addresses = '127.0.0.1'
port = $port
unix_socket_directories = ''
password_encryption = 'scram-sha-256'
CONF
    echo nexo-native-v1 > "$stage/.managed"
    mv "$stage" "$dir"
    stage=''
  fi

  local data="$dir/data"
  if [[ "$target" == --stop-native ]]; then
    if "$bin/pg_ctl" -D "$data" status >/dev/null; then
      "$bin/pg_ctl" -D "$data" -w -m fast stop
    fi
    exit
  fi
  export PGPASSFILE="$dir/pgpass"
  if [[ ! -s "$PGPASSFILE" || -L "$PGPASSFILE" ]]; then
    echo 'Restaure o arquivo pgpass do Nexo antes de iniciar.' >&2; exit 8
  fi
  if ! "$bin/pg_ctl" -D "$data" status >/dev/null; then
    "$bin/pg_ctl" -D "$data" -l "$dir/postgres.log" -w -t 25 start >/dev/null || {
      echo "Verifique a porta $port e $dir/postgres.log." >&2; exit 9
    }
  fi
  [[ "$target" != --start-native ]] || exit 0

  password=$(awk -F: -v port="$port" '$1 == "127.0.0.1" && $2 == port && $3 == "nexo" && $4 == "nexo_app" {print $5}' "$PGPASSFILE")
  [[ "$password" =~ ^[a-f0-9]{64}$ ]] || { echo 'Credencial local inválida.' >&2; exit 8; }
  local psql=("$bin/psql" -X -w -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port")
  # O próprio arquivo de senha é usado pela libpq. Nenhuma senha em argv.
  "${psql[@]}" -U nexo_admin -d postgres >/dev/null <<SQL
SET log_min_error_statement = 'panic';
SELECT 'CREATE DATABASE nexo' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='nexo') \gexec
DO \$\$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nexo_app') THEN
   CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$password';
 END IF;
END \$\$;
REVOKE ALL ON DATABASE nexo FROM PUBLIC;
GRANT CONNECT ON DATABASE nexo TO nexo_app;
SQL
  "${psql[@]}" -U nexo_admin -d nexo -c 'GRANT USAGE,CREATE ON SCHEMA public TO nexo_app' >/dev/null
  "${psql[@]}" -U nexo_app -d nexo -c 'SELECT 1' >/dev/null
  mkdir -p "$home"
  tmp=$(mktemp "$home/.setup-XXXXXX")
  printf 'NEXO_LOCAL=native\nDATABASE_URL=postgresql://nexo_app:%s@127.0.0.1:%s/nexo\n' "$password" "$port" > "$tmp"
  ln "$tmp" "$dest"
  echo "PostgreSQL local configurado. Abra ou reinicie o Nexo."
  exit 0
}
case "$target" in
  --help|-h)
    echo "Uso: bash install-db.sh --native [--install-postgres] | --start-native | --stop-native | --local (Docker) | ALIAS_SSH [--install-docker]"
    exit ;;
  --start-native|--stop-native|--native)
    if [[ $# -gt 1 && ( "$target" != --native || $# -ne 2 || "$2" != --install-postgres ) ]]; then
      echo 'Use --help para consultar as opções.' >&2
      exit 2
    fi
    if [[ "$target" == --native && ( -e "$dest" || -L "$dest" ) ]]; then
      echo "Conexão preservada. Para adicionar um perfil, use Configurações › Conexão." >&2
      exit 3
    fi
    native_postgres "${2:-}"
    ;;
esac
if [[ "$target" != --local && ! "$target" =~ ^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
  echo "Use --local ou um alias SSH confiável." >&2; exit 2
fi
if [[ -e "$dest" ]]; then
  echo "Já existe uma conexão. Use Configurações no Nexo para trocar de banco." >&2; exit 3
fi
mkdir -p "$home"
tmp=$(mktemp "$home/.setup-XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
# The unprivileged app password is returned over the SSH pipe, never via arguments or logs.
install_database() {
  set -euo pipefail
  umask 077
  export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
  if ! command -v docker >/dev/null && [[ "$1" = "install" ]]; then
    if [[ $(id -u) != 0 ]] || ! command -v apt-get >/dev/null; then
      echo "Instale o Docker ou use root em Ubuntu/Debian." >&2; exit 4
    fi
    apt-get update >&2
    DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io openssl >&2
    systemctl enable --now docker >&2
  fi
  if ! docker info >/dev/null 2>&1; then echo "Inicie o Docker e verifique as permissões." >&2; exit 5; fi
  dir="$HOME/.local/share/nexo-db"
  mkdir -p "$dir"
  chmod 700 "$dir"
  name=nexo-postgres
  if docker container inspect "$name" >/dev/null 2>&1; then
    if [[ ! -s "$dir/secret" || "$(docker inspect --format '{{index .Config.Labels "app.nexo.managed"}}' "$name")" != v1 ]]; then
      echo "Contêiner não gerenciado. Nada foi alterado." >&2; exit 6
    fi
    docker start "$name" >/dev/null
  else
    if [[ ! -s "$dir/secret" ]]; then
      if docker volume inspect nexo-pgdata >/dev/null 2>&1; then
        echo "Volume existente sem credencial local. Restaure o arquivo secret antes de continuar." >&2; exit 7
      fi
      openssl rand -hex 32 > "$dir/secret"
      printf 'POSTGRES_PASSWORD=%s\nPOSTGRES_DB=nexo\n' "$(openssl rand -hex 32)" > "$dir/admin.env"
    fi
    docker run -d --restart unless-stopped --name "$name" --label app.nexo.managed=v1 \
      --env-file "$dir/admin.env" -v nexo-pgdata:/var/lib/postgresql/data \
      -p 127.0.0.1:55438:5432 postgres:17-alpine >/dev/null
  fi
  for ((i=0;i<60;i++)); do
    if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d nexo >/dev/null; then break; fi
    sleep 1
  done
  password=$(cat "$dir/secret")
  [[ "$password" =~ ^[a-f0-9]{64}$ ]] || exit 8
  docker exec -i "$name" psql -X -q -U postgres -d nexo -v ON_ERROR_STOP=1 >/dev/null <<SQL
DO \$\$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nexo_app') THEN
   CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$password';
 END IF;
END \$\$;
REVOKE ALL ON DATABASE nexo FROM PUBLIC;
GRANT CONNECT ON DATABASE nexo TO nexo_app;
GRANT USAGE,CREATE ON SCHEMA public TO nexo_app;
SQL
  printf '%s' "$password"
}
if [[ "$target" == --local ]]; then
  password=$(install_database existing)
else
  action=existing
  if [[ "${2:-}" == --install-docker ]]; then action=install; fi
  password=$( { declare -f install_database; echo "install_database $action"; } | /usr/bin/ssh -oBatchMode=yes -oConnectTimeout=10 "$target" 'bash -s')
  printf 'NEXO_SSH_HOST=%s\n' "$target" >> "$tmp"
fi
[[ "$password" =~ ^[a-f0-9]{64}$ ]] || { echo "Falha no retorno da instalação." >&2; exit 9; }
printf 'DATABASE_URL=postgresql://nexo_app:%s@127.0.0.1:55438/nexo\n' "$password" >> "$tmp"
ln "$tmp" "$dest"
echo "PostgreSQL configurado. Abra ou reinicie o Nexo."
