#!/bin/bash
# Run on the Mac. The target database is private to the Docker host.
set -euo pipefail
umask 077
target=${1:---local}
home=${NEXO_HOME:-"$HOME/Library/Application Support/Nexo"}
dest="$home/config.env"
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
