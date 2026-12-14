#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

build=true
sign=false
notarize=false
for action in "$@"; do
  case "$action" in
    --skip-build) build=false ;;
    --sign) sign=true ;;
    --notarize) sign=true; notarize=true ;;
    *) echo "Uso: bash macos/release.sh [--skip-build] [--sign | --notarize]" >&2; exit 2 ;;
  esac
done

if "$sign"; then
  : "${NEXO_SIGN_IDENTITY:?Informe a identidade Developer ID Application.}"
fi
if "$notarize"; then
  : "${NEXO_NOTARY_PROFILE:?Informe o perfil do Chaves para notarytool.}"
fi
if "$build"; then
  npm run build
  bash macos/build.sh
fi

source_app="$PWD/build/Nexo.app"
version="$(plutil -extract CFBundleShortVersionString raw macos/Info.plist)"
arch="$(uname -m)"
if [[ "$(plutil -extract CFBundleIdentifier raw "$source_app/Contents/Info.plist")" != "app.nexo.desktop" ]] ||
   [[ "$(plutil -extract CFBundleShortVersionString raw "$source_app/Contents/Info.plist")" != "$version" ]]; then
  echo "Compile o Nexo $version antes de gerar o pacote." >&2
  exit 1
fi
for executable in Nexo node; do
  lipo "$source_app/Contents/MacOS/$executable" -verify_arch "$arch"
done
codesign --verify --deep --strict "$source_app"

name="Nexo-$version-$arch"
stage="$(mktemp -d "$PWD/build/.nexo-release.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
dir="$stage/$name"
app="$dir/Nexo.app"
mkdir "$dir"
ditto "$source_app" "$app"
cp macos/INSTALAR.txt "$dir/INSTALAR.txt"

if "$sign"; then
  codesign --force --timestamp --options runtime --sign "$NEXO_SIGN_IDENTITY" \
    --entitlements macos/node-entitlements.plist "$app/Contents/MacOS/node"
  codesign --force --timestamp --options runtime --sign "$NEXO_SIGN_IDENTITY" "$app"
  codesign --verify --deep --strict "$app"
  "$app/Contents/MacOS/node" --version
fi

if "$notarize"; then
  ditto -c -k --keepParent --sequesterRsrc "$app" "$stage/submission.zip"
  xcrun notarytool submit "$stage/submission.zip" --keychain-profile "$NEXO_NOTARY_PROFILE" \
    ${NEXO_NOTARY_KEYCHAIN:+--keychain "$NEXO_NOTARY_KEYCHAIN"} --wait
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=2 "$app"
fi
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent --sequesterRsrc "$dir" "$stage/$name.zip"
unzip -tq "$stage/$name.zip"
(cd "$stage" && shasum -a 256 "$name.zip" > "$name.zip.sha256")
mv "$stage/$name.zip" "$stage/$name.zip.sha256" build/
echo "$PWD/build/$name.zip"
echo "$PWD/build/$name.zip.sha256"
if ! "$notarize"; then
  echo 'Pacote sem notarização da Apple. Use localmente para testes.' >&2
fi
