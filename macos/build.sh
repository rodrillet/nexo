#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

desktop=(
  dist/public/{index.html,app.js,app.css,mark.svg,geist.woff2,geist-mono.woff2,licenses.txt}
  dist/public/{claude-color,gemini-color,antigravity-color,codex-color,openai,cursor,githubcopilot,grokbot,grok,mcp}.svg
  dist/public/{guest.html,guest.js,guest.css,install-db.sh,install-vps.sh}
)
service=(dist/public/deploy/{compose.yaml,Caddyfile,init.sql,provision.sh,backup.sh,remote.cjs,Nexo-LICENSE.txt})
guest=(dist/public/deploy/public/{guest.html,guest.js,guest.css,mark.svg,geist.woff2,licenses.txt})
for asset in "${desktop[@]}" "${service[@]}" "${guest[@]}" dist/{server,mcp}.cjs macos/{Nexo.icns,NexoTemplate.svg}; do
  if [[ ! -f "$asset" || -L "$asset" || ! -s "$asset" ]]; then
    echo "Falta $asset. Execute o build da interface e dos serviços primeiro." >&2
    exit 1
  fi
done

runtime="$(node -p 'process.execPath')"
license="$(dirname "$runtime")/../LICENSE"
if ! lipo "$runtime" -verify_arch "$(uname -m)"; then
  echo "A arquitetura do Node.js deve coincidir com a do aplicativo." >&2
  exit 1
fi
if otool -L "$runtime" | tail -n +2 | grep -Ev '^[[:space:]]+(/System/Library/|/usr/lib/)'; then
  echo 'Use a distribuição oficial do Node.js sem dependências externas.' >&2
  exit 1
fi

mkdir -p build
target="$PWD/build/Nexo.app"
if [[ -e "$target" ]] && [[ "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" != "app.nexo.desktop" ]]; then
  echo "Já existe outro aplicativo em $target." >&2
  exit 1
fi
stage="$(mktemp -d "$PWD/build/.nexo.XXXXXX")"
contents="$stage/Nexo.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp macos/Info.plist "$contents/"
swiftc -O -swift-version 6 -target "$(uname -m)-apple-macosx13.5" \
  -module-cache-path "$PWD/build/swift-cache" macos/main.swift -o "$contents/MacOS/Nexo"

cp "$runtime" "$contents/MacOS/node"
cp LICENSE "$contents/Resources/Nexo-LICENSE.txt"
cp "$license" "$contents/Resources/Node-LICENSE.txt"
cp dist/{mcp,server}.cjs "$contents/Resources/"
mkdir -p "$contents/Resources/public/deploy/public"
cp -X "${desktop[@]}" "$contents/Resources/public/"
cp -X "${service[@]}" "$contents/Resources/public/deploy/"
cp -X "${guest[@]}" "$contents/Resources/public/deploy/public/"
cp macos/{Nexo.icns,NexoTemplate.svg} "$contents/Resources/"
codesign --force --sign - "$stage/Nexo.app"
codesign --verify --deep --strict "$stage/Nexo.app"
if [[ -e "$target" ]]; then
  mv "$target" "$stage/previous.app"
fi
if ! mv "$stage/Nexo.app" "$target"; then
  [[ ! -e "$stage/previous.app" ]] || mv "$stage/previous.app" "$target"
  exit 1
fi
# Apenas a versão gerada anteriormente, depois de validar o novo pacote.
rm -rf "$stage/previous.app"
rmdir "$stage"
echo "$target"
