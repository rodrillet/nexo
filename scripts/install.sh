#!/bin/bash
# Instalador para macOS. Guarde o script localmente e confira o SHA-256 antes de executar.
set -euo pipefail
umask 077
version=0.14.0
base="https://github.com/rodrillet/nexo/releases/download/v$version"
archive="Nexo-$version-arm64"

usage() {
  cat <<'DOC'
Uso no Mac
  bash install.sh local [--native [--install-postgres] | --docker] [--no-open]
  bash install.sh ssh ALIAS [--install-docker] [--domain dominio.com] [--no-open]

Local usa PostgreSQL nativo por padrão. --install-postgres permite instalar
a versão 17 pelo Homebrew. --docker requer um Docker local em execução.
SSH usa chave e host já verificados. --install-docker permite preparar Docker
e Compose na VPS com root em Ubuntu ou Debian. Sem domínio, o acesso é privado.
DOC
}
fail() { echo "$*" >&2; exit 1; }

mode="${1:-}"
case "$mode" in
  --help|-h) usage; exit 0 ;;
  local|ssh) shift ;;
  *) usage >&2; exit 2 ;;
esac
target='' domain='' backend='' bootstrap=false launch=true
if [[ "$mode" == ssh ]]; then
  target="${1:-}"
  [[ "$target" =~ ^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || fail 'Informe um alias SSH confiável.'
  shift
fi
while [[ $# -gt 0 ]]; do
  case "$mode/$1" in
    local/--docker|local/--native)
      [[ -z "$backend" ]] || fail 'Escolha apenas um modo de instalação local.'
      backend="$1" ;;
    local/--install-postgres|ssh/--install-docker) bootstrap=true ;;
    ssh/--domain)
      domain="${2:-}"
      [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && ${#domain} -le 253 ]] || fail 'Informe o domínio em letras minúsculas, sem protocolo, porta ou caminho.'
      shift ;;
    */--no-open) launch=false ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done
if [[ "$backend" == --docker && "$bootstrap" == true ]]; then fail 'Use --install-postgres apenas com o modo nativo.'; fi
[[ "$EUID" -ne 0 && "$HOME" == /* && "$HOME" != / ]] || fail 'Execute com a sua conta do Mac, sem sudo.'
[[ -z "${NEXO_DATABASE_URL:-}" ]] || fail 'A conexão está definida por NEXO_DATABASE_URL. Remova a variável antes de instalar.'
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || fail 'Use um Terminal nativo no macOS com Apple Silicon.'
/usr/bin/sw_vers -productVersion | awk -F. '{exit !($1>13 || ($1==13 && $2>=5))}' || fail 'É necessário macOS 13.5 ou superior.'

verify_app() {
  local path="$1" plist="$1/Contents/Info.plist"
  [[ ! -L "$path" && -f "$plist" &&
      "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$plist")" == app.nexo.desktop &&
      "$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$plist")" == "$version" ]] ||
    fail "Aplicativo incompatível em $path. Instale o Nexo $version manualmente. Nada foi substituído."
  /usr/bin/codesign --verify --deep --strict "$path" || fail 'Assinatura do pacote inválida.'
  for name in install-db.sh install-vps.sh; do
    [[ -s "$path/Contents/Resources/public/$name" && ! -L "$path/Contents/Resources/public/$name" ]] ||
      fail 'Pacote de instalação incompleto.'
  done
}
app="$HOME/Applications/Nexo.app"
if [[ ! -e "$app" && ! -L "$app" ]]; then
  if [[ -e /Applications/Nexo.app || -L /Applications/Nexo.app ]]; then
    app=/Applications/Nexo.app
  else
    mkdir -p "$HOME/Applications"
    work="$(mktemp -d "$HOME/Applications/.nexo-install.XXXXXXXX")"
    trap 'rm -rf -- "$work"' EXIT
    echo "Baixando o Nexo ${version}…"
    for file in "$archive.zip" "$archive.zip.sha256"; do
      curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
        --connect-timeout 15 --max-time 600 --retry 2 -o "$work/$file" "$base/$file"
    done
    expected="$(awk 'NR == 1 {print $1}' "$work/$archive.zip.sha256")"
    [[ "$expected" =~ ^[a-f0-9]{64}$ && "$(shasum -a 256 "$work/$archive.zip" | cut -d' ' -f1)" == "$expected" ]] ||
      fail 'Falha na verificação SHA-256. A instalação foi cancelada.'
    /usr/bin/ditto -x -k "$work/$archive.zip" "$work"
    verify_app "$work/$archive/Nexo.app"
    [[ ! -e "$app" && ! -L "$app" ]] || fail 'Outro aplicativo já existe no destino.'
    mv "$work/$archive/Nexo.app" "$app"
  fi
fi
verify_app "$app"
public="$app/Contents/Resources/public"
home="${NEXO_HOME:-$HOME/Library/Application Support/Nexo}"
if [[ "$mode" == ssh ]]; then
  set -- "$target"
  if "$bootstrap"; then set -- "$@" --install-docker; fi
  if [[ -n "$domain" ]]; then set -- "$@" --domain "$domain"; fi
  /bin/bash "$public/install-vps.sh" "$@"
elif [[ -e "$home/config.env" || -L "$home/config.env" ]]; then
  echo 'Conexão atual preservada. Para adicionar outro banco, use Configurações › Conexão.'
else
  set -- --native
  if [[ "$backend" == --docker ]]; then set -- --local; fi
  if "$bootstrap"; then set -- "$@" --install-postgres; fi
  /bin/bash "$public/install-db.sh" "$@"
fi
echo "Nexo $version em $app"
if "$launch"; then /usr/bin/open "$app"; fi
