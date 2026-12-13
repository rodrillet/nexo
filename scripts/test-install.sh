#!/bin/bash
# Exercita o instalador macOS com um pacote assinado descartável, sem rede nem banco real.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
unset NEXO_DATABASE_URL NEXO_SSH_HOST NEXO_HOME
work="$(mktemp -d /tmp/nexo-install.XXXXXXXX)"
trap 'rm -rf -- "$work"' EXIT
export HOME="$work/home" PATH="$work/bin:$PATH" FIXTURE="$work"
version=$(awk -F= '/^version=/{print $2}' scripts/install.sh)
name="Nexo-$version-arm64"
pkg="$work/$name"
app="$pkg/Nexo.app"
mkdir -p "$work/bin" "$HOME" "$app/Contents/MacOS" "$app/Contents/Resources/public"
# Nunca reutilize um app instalado no computador que roda o teste.
sed "s| /Applications/Nexo.app| $work/global/Nexo.app|g; s|app=/Applications/Nexo.app|app=$work/global/Nexo.app|g" scripts/install.sh > "$work/install.sh"
cp macos/Info.plist "$app/Contents/Info.plist"
/usr/bin/plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
echo 'int main(void) {return 0;}' | xcrun clang -x c - -o "$app/Contents/MacOS/Nexo"
for file in install-db.sh install-vps.sh; do
  cat > "$app/Contents/Resources/public/$file" <<'STUB'
printf '%s\n' "${0##*/} $*" >> "$HOME/calls"
STUB
done
/usr/bin/codesign --force --sign - "$app"
/usr/bin/ditto -c -k --keepParent "$pkg" "$work/$name.zip"
(cd "$work" && shasum -a 256 "$name.zip" > "$name.zip.sha256")
cat > "$work/bin/curl" <<'STUB'
#!/bin/bash
set -eu
while [[ $1 != -o ]]; do shift; done
[[ "$3" == https://github.com/rodrillet/nexo/releases/download/v*/Nexo-*-arm64.zip* ]] || exit 1
cp "$FIXTURE/${3##*/}" "$2"
STUB
chmod 700 "$work/bin/curl"
run() { /bin/bash "$work/install.sh" "$@" --no-open; }
reject() { if run "$@" >/dev/null 2>&1; then echo "Opção inesperadamente aceita: $*" >&2; exit 1; fi; }
reject ssh '-oProxyCommand=true'
reject ssh servidor --domain 'https://exemplo.com/'
reject local --docker --install-postgres
reject local --native --docker
cp "$work/$name.zip.sha256" "$work/good"
echo 'invalido' > "$work/$name.zip.sha256"
reject local
[[ ! -e "$HOME/Applications/Nexo.app" && ! -e "$HOME/calls" ]]
cp "$work/good" "$work/$name.zip.sha256"
run local --install-postgres
run local --docker
run ssh servidor --install-docker --domain nexo.example.com
run ssh usuario@servidor
mkdir -p "$HOME/Library/Application Support/Nexo"
echo perfil > "$HOME/Library/Application Support/Nexo/config.env"
run local
[[ "$(cat "$HOME/Library/Application Support/Nexo/config.env")" == perfil ]]
diff - "$HOME/calls" <<'CALLS'
install-db.sh --native --install-postgres
install-db.sh --local
install-vps.sh servidor --install-docker --domain nexo.example.com
install-vps.sh usuario@servidor
CALLS
echo 'alterado' >> "$HOME/Applications/Nexo.app/Contents/Resources/public/install-db.sh"
reject local
echo 'Download simulado, checksum, assinatura ad hoc, perfis e parâmetros local/SSH verificados.'
