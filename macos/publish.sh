#!/bin/bash
# Publica a versão atual em GitHub Releases a partir do build local, sem GitHub Actions.
# Monta os quatro arquivos que o instalador e o README esperam:
#   Nexo-<versão>-<arch>.zip, o SHA-256 dele, install.sh e o SHA-256 dele.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'DOC'
Uso: bash macos/publish.sh NOTAS.md [--title 'Título'] [--draft] [--dry-run]

NOTAS.md traz o texto da página da versão. --draft cria um rascunho para revisar
no GitHub. --dry-run monta e confere os arquivos em build/ e não publica.
Rode antes: npm run desktop, na mesma revisão que será publicada.
DOC
  exit 2
}
fail() { echo "$*" >&2; exit 1; }

notes='' title='' draft=false dry=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --title) title="${2:-}"; [[ -n "$title" ]] || usage; shift ;;
    --draft) draft=true ;;
    --dry-run) dry=true ;;
    -*) usage ;;
    *) [[ -z "$notes" ]] || usage; notes="$1" ;;
  esac
  shift
done
[[ -n "$notes" && -s "$notes" ]] || usage

version="$(node -p 'require("./package.json").version')"
tag="v$version"
arch="$(uname -m)"
archive="Nexo-$version-$arch.zip"
[[ "$(plutil -extract CFBundleShortVersionString raw macos/Info.plist)" == "$version" ]] ||
  fail 'Info.plist diverge do package.json.'
grep -qx "version=$version" scripts/install.sh || fail 'scripts/install.sh diverge do package.json.'

# A página da versão aponta para a revisão publicada: nada local fora dela.
[[ -z "$(git status --porcelain)" ]] || fail 'Há mudanças locais. Publique a partir de uma revisão limpa.'
git fetch --quiet origin main
commit="$(git rev-parse HEAD)"
[[ "$commit" == "$(git rev-parse origin/main)" ]] || fail 'Publique a partir da main atualizada (HEAD igual a origin/main).'
if git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
  fail "A tag $tag já existe no GitHub."
fi

# O README e o guia publicam o SHA-256 do instalador: precisam ser os desta revisão.
installer_sum="$(shasum -a 256 scripts/install.sh | cut -d' ' -f1)"
for doc in README.md docs/INSTALACAO.md; do
  grep -q "releases/download/$tag/install.sh" "$doc" || fail "$doc não aponta para o instalador da $tag."
  grep -q "$installer_sum  install.sh" "$doc" || fail "$doc não traz o SHA-256 atual de scripts/install.sh."
done

bash macos/release.sh --skip-build
cp scripts/install.sh build/install.sh
(
  cd build
  shasum -a 256 install.sh > install.sh.sha256
  shasum -a 256 -c install.sh.sha256 "$archive.sha256"
)
files=("build/$archive" "build/$archive.sha256" build/install.sh build/install.sh.sha256)
if "$dry"; then
  printf '%s\n' "${files[@]}"
  echo "Conferido. Nada foi publicado ($tag, revisão ${commit:0:7})."
  exit 0
fi

set -- "$tag" "${files[@]}" --target "$commit" --title "${title:-Nexo $version para macOS}" --notes-file "$notes"
if "$draft"; then set -- "$@" --draft; fi
gh release create "$@"
gh release view "$tag" --json url --jq .url
