#!/usr/bin/env bash
# Executado na VPS, dentro do diretório temporário recebido pelo SSH.
set -euo pipefail
umask 077
if [[ -t 1 ]]; then
  echo 'Inicie a instalação pelo aplicativo ou por install-vps.sh no Mac.' >&2
  exit 2
fi
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
# O perfil TLS precisa refletir exclusivamente a escolha desta instalação.
unset COMPOSE_PROFILES NEXO_DOMAIN NEXO_RELEASE
payload="$(cd "$(dirname "$0")" && pwd)"
target="${NEXO_DEPLOY_DIR:-$HOME/.local/share/nexo-server}"
project="${NEXO_COMPOSE_PROJECT:-nexo-server}"
db_port="${NEXO_DB_PORT:-55439}"
http_port="${NEXO_HTTP_PORT:-47832}"
domain="${1:-}"
bootstrap="${2:-}"
[[ "$project" =~ ^[a-z][a-z0-9-]+$ ]] || exit 2
for p in "$db_port" "$http_port"; do
  [[ "$p" =~ ^[1-9][0-9]{3,4}$ ]] && ((p>=1024 && p<65536)) || exit 2
done
if [[ "$domain" != "-" && -n "$domain" ]]; then
  [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && ${#domain} -le 253 ]] || exit 2
else
  domain=''
fi
if [[ "$bootstrap" == install ]] && ! docker compose version >/dev/null 2>&1; then
  if [[ "$(id -u)" != 0 ]] || ! command -v apt-get >/dev/null || ! command -v systemctl >/dev/null; then
    echo "Para instalar Docker, use root em Ubuntu/Debian com systemd." >&2; exit 4
  fi
  apt-get update >&2
  # Não altere um motor existente. Tente instalar apenas o plugin compatível.
  packages=(openssl)
  if ! command -v docker >/dev/null; then packages+=(docker.io); fi
  if apt-cache show docker-compose-plugin >/dev/null 2>&1; then packages+=(docker-compose-plugin)
  elif apt-cache show docker-compose-v2 >/dev/null 2>&1; then packages+=(docker-compose-v2)
  elif apt-cache show docker-compose 2>/dev/null | grep -E '^Version: ([[:digit:]]+:)?[2-9]\.' >/dev/null; then packages+=(docker-compose)
  else echo 'Instale o Docker Engine e Compose v2 conforme a documentação da sua distribuição.' >&2; exit 4
  fi
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${packages[@]}" >&2
  systemctl enable --now docker >&2
fi
docker info >/dev/null 2>&1 || { echo 'Inicie o Docker e confira as permissões.' >&2;exit 5; }
docker compose version >/dev/null || exit 5
command -v openssl >/dev/null || { echo 'Instale openssl no servidor.' >&2; exit 5; }
mkdir -p "$target"
cd "$target"
if [[ ! -f .managed && -n "$(ls -A)" ]]; then echo 'O diretório existente não pertence ao Nexo.' >&2; exit 6; fi
if [[ -f .managed && "$(cat .managed)" != "$project" ]]; then echo 'Projeto Compose diferente.' >&2; exit 6; fi
if [[ ! -f .managed ]]; then
  if [[ -n "$(docker volume ls -q --filter "name=^${project}_(pgdata|redisdata|caddydata|caddyconfig)$")" || -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]; then
    echo 'Projeto ou volume existente. Restaure o diretório de implantação.' >&2; exit 6
  fi
  printf '%s\n' "$project" > .managed
fi
chmod 700 .
mkdir .install-lock 2>/dev/null || { echo 'Outra instalação está em andamento.' >&2; exit 6; }
trap 'rmdir .install-lock' EXIT
mkdir -p .secrets public
chmod 700 .secrets
chmod 755 public
for key in db_admin db_app redis_password; do
  file=".secrets/$key"
  if [[ ! -f "$file" ]]; then
    if docker volume inspect "${project}_pgdata" >/dev/null 2>&1 || [[ -f .env ]]; then
      echo "Credencial ausente. Restaure .secrets antes de prosseguir." >&2; exit 7
    fi
    (set -C; openssl rand -hex 32 > "$file")
  fi
  [[ "$(cat "$file")" =~ ^[a-f0-9]{64}$ ]] || exit 7
  # Segredos ficam sob dois diretórios 0700 no host. Os serviços rodam com UIDs distintos.
  chmod 0444 "$file"
done
# Webhooks são opcionais e exigem vínculo explícito entre projeto e repositório.
hooks=.secrets/github_webhooks.json
if [[ ! -e "$hooks" ]]; then (set -C; printf '[]\n' > "$hooks"); fi
[[ -f "$hooks" && ! -L "$hooks" ]] || exit 7
chmod 0444 "$hooks"
files=(compose.yaml backup.sh init.sql remote.cjs Caddyfile Nexo-LICENSE.txt public/{guest.html,guest.js,guest.css,geist.woff2,mark.svg,licenses.txt})
for name in "${files[@]}"; do
  [[ -f "$payload/$name" && ! -L "$payload/$name" && -s "$payload/$name" ]] || { echo "Pacote incompleto: $name." >&2; exit 8; }
  install -m 0644 "$payload/$name" "$name.next"
  mv "$name.next" "$name"
done
release="$(cat "${files[@]}" | openssl dgst -sha256 -r | cut -d ' ' -f1)"
printf 'COMPOSE_PROJECT_NAME=%s\nNEXO_DB_PORT=%s\nNEXO_HTTP_PORT=%s\nNEXO_DOMAIN=%s\nNEXO_RELEASE=%s\n' "$project" "$db_port" "$http_port" "$domain" "$release" > .env.next
if [[ -n "$domain" ]]; then echo 'COMPOSE_PROFILES=tls' >> .env.next; fi
mv .env.next .env
compose() { docker compose -p "$project" --env-file .env -f compose.yaml "$@"; }
compose config -q >&2
if [[ -z "$domain" ]]; then
  compose --profile tls stop caddy >&2
fi
compose up --wait --wait-timeout 180 -d >&2
# Este canal privado é capturado pelo instalador no Mac. Nunca use xtrace.
cat .secrets/db_app
