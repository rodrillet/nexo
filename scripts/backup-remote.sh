#!/bin/bash
# Backup do banco do Nexo feito a partir do Mac, para bancos fora do deploy
# gerenciado (onde deploy/backup.sh não se aplica). Usa o mesmo config.env do app:
# DATABASE_URL e, se houver, NEXO_SSH_HOST. O pg_dump roda no servidor, com a
# versão do próprio PostgreSQL, e a URL nunca aparece na linha de comando.
#
#   bash backup-remote.sh run             faz uma cópia, valida e registra a saúde
#   bash backup-remote.sh schedule HH:MM  agenda diariamente pelo launchd
#   bash backup-remote.sh unschedule      remove o agendamento
set -euo pipefail
umask 077

home="${NEXO_HOME:-$HOME/Library/Application Support/Nexo}"
dir="$home/backups"
keep="${NEXO_BACKUP_KEEP:-14}"
label=app.nexo.backup
plist="$HOME/Library/LaunchAgents/$label.plist"
fail() { printf 'backup-remote: %s\n' "$1" >&2; exit 1; }

[[ -f "$home/config.env" ]] || fail "config.env não encontrado em $home."
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' "$home/config.env" | head -1)"
NEXO_SSH_HOST="$(sed -n 's/^NEXO_SSH_HOST=//p' "$home/config.env" | head -1)"
[[ -n "$DATABASE_URL" ]] || fail 'DATABASE_URL ausente.'

# Executa um comando no lado do banco: via SSH quando o app usa túnel, senão local.
# A primeira linha do stdin é a URL; o resto segue para o comando.
remote() {
  if [[ -n "$NEXO_SSH_HOST" ]]; then
    /usr/bin/ssh -oBatchMode=yes -oConnectTimeout=15 "$NEXO_SSH_HOST" "read -r url; $1"
  else
    bash -c "read -r url; $1"
  fi
}

record() {
  { printf '%s\n' "$DATABASE_URL"; cat <<SQL; } | remote 'psql -X -q -v ON_ERROR_STOP=1 "$url"' >/dev/null
SET client_min_messages=warning;
CREATE TABLE IF NOT EXISTS public.nexo_backup_health (
  singleton boolean PRIMARY KEY CHECK(singleton), checked_at timestamptz NOT NULL,
  valid_at timestamptz, bytes bigint, last_attempt_ok boolean NOT NULL
);
INSERT INTO public.nexo_backup_health(singleton, checked_at, valid_at, bytes, last_attempt_ok)
VALUES (true, now(), CASE WHEN $1 THEN now() END, NULLIF('${2:-}','')::bigint, $1)
ON CONFLICT (singleton) DO UPDATE SET
  checked_at=EXCLUDED.checked_at, last_attempt_ok=EXCLUDED.last_attempt_ok,
  valid_at=COALESCE(EXCLUDED.valid_at,nexo_backup_health.valid_at),
  bytes=COALESCE(EXCLUDED.bytes,nexo_backup_health.bytes);
SQL
}

run() {
  mkdir -p "$dir"
  local out="$dir/daily-$(date +%Y%m%d-%H%M%S).dump" tmp
  tmp="$out.partial"
  if printf '%s\n' "$DATABASE_URL" | remote 'pg_dump -Fc --no-owner "$url"' >"$tmp" &&
    [[ -s "$tmp" ]] && pg_restore -l "$tmp" | grep -q 'TABLE DATA'; then
    mv "$tmp" "$out"
    record true "$(stat -f %z "$out")"
    # Mantém as cópias diárias mais recentes; as de atualização (pre-*) ficam.
    ls -1t "$dir"/daily-*.dump 2>/dev/null | tail -n +"$((keep + 1))" | while read -r old; do rm -f -- "$old"; done
    printf 'Backup verificado: %s\n' "$out"
  else
    rm -f -- "$tmp"
    record false || true
    fail 'a cópia falhou ou não pôde ser lida.'
  fi
}

case "${1:-}" in
  run) run ;;
  schedule)
    [[ "${2:-}" =~ ^([01][0-9]|2[0-3]):([0-5][0-9])$ ]] || fail 'Use schedule HH:MM.'
    hour=$((10#${BASH_REMATCH[1]})) minute=$((10#${BASH_REMATCH[2]}))
    # Copia o script para fora do repositório: o agendamento não depende do checkout.
    cp "$0" "$home/backup-remote.sh"
    mkdir -p "$(dirname "$plist")"
    cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$home/backup-remote.sh</string><string>run</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key><dict>
    <key>Hour</key><integer>$hour</integer><key>Minute</key><integer>$minute</integer>
  </dict>
  <key>StandardErrorPath</key><string>$dir/backup.log</string>
  <key>StandardOutPath</key><string>$dir/backup.log</string>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$plist"
    printf 'Backup agendado para %s todos os dias.\n' "$2"
    ;;
  unschedule)
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
    rm -f -- "$plist"
    printf 'Agendamento removido.\n'
    ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
