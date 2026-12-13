#!/usr/bin/env bash
# Operações explícitas no host da VPS. Nenhuma credencial trafega por argumentos.
set -euo pipefail
umask 077
export LC_ALL=C
unset COMPOSE_PROFILES NEXO_RELEASE NEXO_DOMAIN
usage() {
  cat <<'HELP'
Uso na VPS, em ~/.local/share/nexo-server
  bash backup.sh configure [--destination /volume/privado] [--keep 14]
  bash backup.sh run
  bash backup.sh schedule HH:MM
  bash backup.sh unschedule
  bash backup.sh verify /caminho/arquivo.nexo.cms
  bash backup.sh extract /caminho/arquivo.nexo.cms /caminho/novo.dump
HELP
}
fail() { echo "$*" >&2; exit 1; }
op="${1:-}"
case "$op" in
  configure) shift ;;
  schedule|verify) [[ $# = 2 ]] || { usage; exit 2; } ;;
  run|unschedule) [[ $# = 1 ]] || { usage; exit 2; } ;;
  extract) [[ $# = 3 ]] || { usage; exit 2; } ;;
  --help|-h) usage; exit 0 ;;
  *) usage; exit 2 ;;
esac

base="$(cd "$(dirname "$0")" && pwd -P)"
cd "$base"
[[ -f .managed && ! -L .managed && -f compose.yaml && -f .env ]] || fail 'Use o diretório de implantação do Nexo.'
project="$(cat .managed)"
[[ "$project" =~ ^[a-z][a-z0-9-]+$ ]] || fail 'Identificador de implantação inválido.'
compose() { docker compose -p "$project" --env-file .env -f compose.yaml "$@"; }
sql() { compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U nexo_app -d nexo "$@"; }
record() {
  # A falha de uma tentativa preserva a data e o tamanho da última cópia verificada.
  sql -v ok="$1" -v bytes="${2:-}" <<'SQL'
SET client_min_messages=warning;
CREATE TABLE IF NOT EXISTS public.nexo_backup_health (
  singleton boolean PRIMARY KEY CHECK(singleton), checked_at timestamptz NOT NULL,
  valid_at timestamptz, bytes bigint, last_attempt_ok boolean NOT NULL
);
INSERT INTO public.nexo_backup_health(singleton, checked_at, valid_at, bytes, last_attempt_ok)
SELECT true, now(), CASE WHEN :'ok'::boolean THEN now() END, NULLIF(:'bytes','')::bigint, :'ok'::boolean
ON CONFLICT (singleton) DO UPDATE SET
  checked_at=EXCLUDED.checked_at, last_attempt_ok=EXCLUDED.last_attempt_ok,
  valid_at=COALESCE(EXCLUDED.valid_at,nexo_backup_health.valid_at),
  bytes=COALESCE(EXCLUDED.bytes,nexo_backup_health.bytes);
SQL
}

state="$base/.backup"
key="$state/private.pem"
cert="$state/certificate.pem"
config="$state/config"
[[ ! -L "$state" ]] || fail 'Pasta de backup inválida.'
mkdir -p "$state"
[[ -O "$state" ]] || fail 'O diretório de backup pertence a outro usuário.'
chmod 700 "$state"
mkdir "$state/lock" 2>/dev/null || fail 'Existe uma operação de backup em andamento. Verifique .backup/lock.'
stage=''
container=''
attempt=no
cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if [[ -n "$container" ]]; then docker stop -t 5 "$container" >/dev/null || true; fi
  if [[ -n "$stage" && -f "$stage" ]]; then rm -- "$stage"; fi
  if [[ "$attempt" = yes ]]; then
    record false || echo 'Não foi possível registrar a falha no PostgreSQL.' >&2
    echo 'Backup falhou. Confira o destino, o Docker, o banco e a chave de recuperação.' >&2
  fi
  rmdir "$state/lock"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

schedule() {
  command -v crontab >/dev/null || fail 'Instale o cron e habilite o serviço na VPS.'
  local marker="# nexo-backup-$project" rule='' clock
  if [[ "$op" = schedule ]]; then
    clock="$1"
    [[ "$clock" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || fail 'Use HH:MM, com hora entre 00 e 23.'
    [[ "$base" =~ ^[a-zA-Z0-9_./\ -]+$ ]] || fail 'Caminho incompatível com o cron. Agende manualmente.'
    rule="$((10#${clock#*:})) $((10#${clock%:*})) * * * /bin/bash '$base/backup.sh' run $marker"
  fi
  # Preserva as regras de outros serviços e recusa leitura inconclusiva.
  stage="$(mktemp "$state/cron.XXXXXXXX")"
  if ! crontab -l >"$stage" 2>"$state/lock/error"; then
    if ! grep -qi 'no crontab for' "$state/lock/error"; then
      rm -- "$state/lock/error"
      fail 'Não foi possível ler o crontab atual.'
    fi
    : > "$stage"
  fi
  rm -- "$state/lock/error"
  {
    awk -v marker="$marker" 'substr($0,length($0)-length(marker)+1)!=marker' "$stage"
    if [[ -n "$rule" ]]; then printf '%s\n' "$rule"; fi
  } | crontab -
  if [[ -n "$rule" ]]; then echo "Backup diário programado para $clock no horário da VPS."
  else echo 'Agendamento do Nexo removido.'; fi
}
if [[ "$op" = unschedule ]]; then schedule ''; exit 0; fi

credentials() {
  for file in "$key" "$cert"; do
    [[ -s "$file" && -O "$file" && ! -L "$file" ]] || fail 'Restaure os arquivos originais de .backup antes de continuar.'
    chmod 600 "$file"
  done
}

decrypt() {
  openssl cms -decrypt -binary -inform DER -in "$1" -recip "$cert" -inkey "$key"
}

verify() {
  local file="$1"
  # O CMS pode encaminhar blocos antes de conferir a etiqueta GCM final.
  decrypt "$file" > /dev/null
  # Sem acesso à rede, sem volumes do banco de origem ou diretórios do host.
  container="$(docker run --rm -d --network none --label "nexo.verify=$project" \
    -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=nexo postgres:17-alpine)"
  for ((i=0;i<90;i++)); do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres -d nexo; then break; fi
    sleep 1
  done
  ((i<90)) || fail 'PostgreSQL de validação indisponível.'
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d nexo <<'SQL'
CREATE ROLE nexo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE ALL ON DATABASE nexo FROM PUBLIC;
GRANT CONNECT ON DATABASE nexo TO nexo_app;
GRANT USAGE, CREATE ON SCHEMA public TO nexo_app;
SQL
  decrypt "$file" | docker exec -i "$container" pg_restore -U nexo_app -d nexo \
    --no-owner --no-privileges --single-transaction --exit-on-error
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U nexo_app -d nexo <<'SQL'
DO $$ BEGIN
  PERFORM count(*) FROM public.nexo_projects;
  PERFORM count(*) FROM public.nexo_tasks;
  PERFORM count(*) FROM public.nexo_activity;
  PERFORM count(*) FROM public.nexo_notes;
  PERFORM count(*) FROM public.nexo_sessions;
  IF EXISTS (SELECT 1 FROM public.nexo_tasks t LEFT JOIN public.nexo_projects p ON t."projectId"=p.id WHERE p.id IS NULL)
    THEN RAISE EXCEPTION 'Tarefa sem projeto'; END IF;
END $$;
SQL
  docker stop -t 5 "$container" >/dev/null
  container=''
}

if [[ "$op" = verify || "$op" = extract ]]; then
  credentials
  [[ -s "$2" && -f "$2" && ! -L "$2" ]] || fail 'Informe o caminho de uma cópia privada.'
  if [[ "$op" = verify ]]; then
    verify "$2"
    echo 'Restauração verificada em PostgreSQL descartável.'
  else
    [[ "$3" = /* && ! -e "$3" && ! -L "$3" ]] || fail 'Informe um novo caminho absoluto para o dump.'
    stage="$(mktemp "$(dirname "$3")/.nexo-restore.XXXXXXXX")"
    decrypt "$2" >"$stage"
    ln "$stage" "$3"
    echo 'Dump descriptografado. Após a recuperação elimine a cópia em texto claro.'
  fi
  exit 0
fi

keep=14
destination="$HOME/.local/share/nexo-backups"
if [[ -f "$config" && ! -L "$config" ]]; then
  { read -r keep; IFS= read -r destination; } < "$config"
elif [[ "$op" != configure ]]; then
  fail 'Configure o backup antes de agendar ou executar.'
fi
if [[ "$op" = configure ]]; then
  while (( $# )); do
    [[ $# -ge 2 ]] || fail 'Falta o valor da opção.'
    case "$1" in
      --keep) keep="$2" ;;
      --destination) destination="$2" ;;
      *) fail 'Opção de backup desconhecida.' ;;
    esac
    shift 2
  done
fi
if [[ ! "$keep" =~ ^[1-9][0-9]{0,2}$ ]] || ((keep>365)); then fail 'Guarde de 1 a 365 cópias.'; fi
[[ "$destination" = /* && "$destination" != / && ! "$destination" =~ [[:cntrl:]] ]] || fail 'Use um caminho absoluto para o destino.'
dir="$destination/$project"
if [[ "$op" = configure ]]; then
  [[ ! -L "$dir" && ! -L "$destination" ]] || fail 'Use uma pasta própria, sem links.'
  mkdir -p "$destination"
  if [[ ! -e "$dir" ]]; then mkdir "$dir"
  elif [[ ! -f "$dir/.nexo-owner" && -n "$(ls -A "$dir")" ]]; then
    fail 'A pasta de destino contém arquivos de outra instalação.'
  fi
  [[ -d "$dir" && -O "$dir" ]] || fail 'Pasta de destino inválida.'
  chmod 700 "$dir"
  if [[ ! -e "$config" && ! -e "$key" && ! -e "$cert" && ! -e "$dir/.nexo-owner" ]]; then
    # O par não é regenerado na reinstalação ou ao trocar o destino.
    openssl req -x509 -newkey rsa:3072 -keyout "$key" -out "$cert" -nodes \
      -subj /CN=NexoBackup -days 3650 2>/dev/null || fail 'Falha ao criar a chave privada com OpenSSL.'
  fi
fi

if [[ "$op" = run ]]; then attempt=yes; fi
credentials
owner="$(openssl dgst -sha256 -r "$cert" | cut -d ' ' -f1)"
[[ -d "$dir" && ! -L "$dir" && ! -L "$destination" && -O "$dir" ]] || fail 'Confira o volume de destino.'
if [[ "$op" = configure && ! -e "$dir/.nexo-owner" ]]; then
  (set -C; printf '%s\n' "$owner" > "$dir/.nexo-owner")
fi
[[ -f "$dir/.nexo-owner" && ! -L "$dir/.nexo-owner" && "$(cat "$dir/.nexo-owner")" = "$owner" ]] ||
  fail 'Destino indisponível ou de outra chave de recuperação.'

case "$op" in
  configure)
    stage="$(mktemp "$state/config.XXXXXXXX")"
    printf '%s\n%s\n' "$keep" "$destination" > "$stage"
    mv "$stage" "$config"
    stage=''
    echo "Destino $dir. Limite de cópias mantidas em $keep."
    echo 'Guarde .backup/private.pem e .backup/certificate.pem fora desta VPS em local seguro.'
    exit 0 ;;
  schedule) schedule "$2"; exit 0 ;;
esac

stage="$(mktemp "$dir/.nexo.XXXXXXXX")"
compose exec -T postgres pg_dump -U nexo_app -d nexo -Fc --no-owner --no-privileges \
  --exclude-table=public.nexo_backup_health --exclude-table=public.nexo_service_health |
  openssl cms -encrypt -aes-256-gcm -binary -stream -outform DER -out "$stage" \
    -recip "$cert" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256
verify "$stage"
bytes="$(wc -c < "$stage" | tr -d ' ')"
file="$dir/$(date -u +%Y%m%dT%H%M%SZ)-$(openssl rand -hex 6).nexo.cms"
ln "$stage" "$file"
record true "$bytes"
attempt=no
# A retenção trabalha só dentro da pasta marcada e só após uma nova validação.
copies=()
for item in "$dir"/*.nexo.cms; do
  if [[ -f "$item" && ! -L "$item" && -O "$item" && "${item##*/}" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}\.nexo\.cms$ ]]; then
    copies+=("$item")
  fi
done
for ((i=0;i<${#copies[@]}-keep;i++)); do
  [[ "${copies[i]}" = "$file" ]] || rm -- "${copies[i]}"
done
echo "Backup e restauração verificados em $file."
