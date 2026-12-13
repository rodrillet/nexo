#!/bin/bash
# No Mac, envie apenas o pacote de serviço. Nenhuma credencial preexistente vai para a VPS.
set -euo pipefail
umask 077
target="${1:-}"
if [[ ! "$target" =~ ^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
  echo 'Uso: bash install-vps.sh ALIAS_SSH [--install-docker] [--domain dominio.com]' >&2
  exit 2
fi
shift
domain=-
bootstrap=existing
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain)
      domain="${2:-}"
      [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ && ${#domain} -le 253 ]] || {
        echo 'Use um domínio em minúsculas, sem protocolo, porta ou caminho.' >&2; exit 2
      }
      shift 2 ;;
    --install-docker) bootstrap=install; shift ;;
    *) echo 'Opção desconhecida.' >&2;exit 2 ;;
  esac
done

root="$(cd "$(dirname "$0")" && pwd)"
dir="$root/deploy"
if [[ ! -s "$dir/remote.cjs" ]]; then dir="$root/../dist/public/deploy"; fi
if [[ ! -s "$dir/remote.cjs" ]]; then echo 'Pacote ausente. Compile com npm run build.' >&2;exit 3;fi
files=(compose.yaml backup.sh Caddyfile init.sql provision.sh remote.cjs Nexo-LICENSE.txt public/{guest.html,guest.css,guest.js,mark.svg,geist.woff2,licenses.txt})
for name in "${files[@]}"; do
  if [[ ! -f "$dir/$name" || -L "$dir/$name" || ! -s "$dir/$name" ]]; then
    echo "Arquivo do pacote ausente ou inválido: $name" >&2
    exit 3
  fi
done
home="${NEXO_HOME:-$HOME/Library/Application Support/Nexo}"
mkdir -p "$home/profiles"
tmp="$(mktemp "$home/.vps-XXXXXX")"
trap 'rm -f -- "$tmp"' EXIT
echo 'Enviando os serviços e verificando o Docker pelo SSH…'
command='set -eu; umask 077; stage=$(mktemp -d); trap '\''rm -rf -- "$stage"'\'' EXIT; tar -xf - -C "$stage"; bash "$stage/provision.sh"'
# Ambos os argumentos aceitam somente caracteres de domínio e literais verificados.
password="$(
  COPYFILE_DISABLE=1 tar --no-xattrs -C "$dir" -cf - "${files[@]}" |
    /usr/bin/ssh -oBatchMode=yes -oConnectTimeout=12 -oServerAliveInterval=20 -T "$target" "$command $domain $bootstrap"
)"
[[ "$password" =~ ^[a-f0-9]{64}$ ]] || { echo 'Falha no retorno da instalação. Nenhuma conexão local foi alterada.' >&2; exit 9; }
url='http://127.0.0.1:47832/mcp'
if [[ "$domain" != - ]]; then url="https://$domain/mcp";fi
uri="postgresql://nexo_app:$password@127.0.0.1:55439/nexo"
printf 'DATABASE_URL=%s\nNEXO_SSH_HOST=%s\nNEXO_REMOTE_URL=%s\n' "$uri" "$target" "$url" > "$tmp"
if [[ ! -e "$home/config.env" ]] && ln "$tmp" "$home/config.env"; then
  echo 'Conexão SSH criada. Abra ou reinicie o Nexo.'
else
  id="$(printf '%s%s' "$target" "$uri" | shasum -a 256 | cut -c1-20)"
  profile="$home/profiles/$id.env"
  if [[ ! -e "$profile" ]]; then ln "$tmp" "$profile"; fi
  echo 'Conexão atual preservada. Se necessário, reabra o Nexo e escolha o perfil em Configurações › Conexão.'
fi
echo "MCP da VPS: $url"
if [[ "$domain" == - ]]; then
  echo "Acesso privado: ssh -NT -L 127.0.0.1:47832:127.0.0.1:47832 $target"
else
  echo "Verifique o certificado HTTPS antes de compartilhar um convite."
fi
