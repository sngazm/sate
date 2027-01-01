#!/bin/bash
# 署名・公証済みの配布用 DMG を、この Mac で作って検証する。GitHub Releases への公開はしない。
#
# 必要なもの（どれもリポジトリには入れない）:
# - ログインキーチェーンの「Developer ID Application」証明書と秘密鍵
# - ~/.appstoreconnect/notary.env（APPLE_API_KEY、APPLE_API_ISSUER、APPLE_API_KEY_PATH を export する）
# - rustup target add aarch64-apple-darwin x86_64-apple-darwin
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
  echo "コミットしていない変更があります。コミットしてから実行してください。" >&2
  exit 1
fi

# shellcheck source=/dev/null
source "$HOME/.appstoreconnect/notary.env"
if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
  APPLE_SIGNING_IDENTITY=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)".*/\1/p' | head -1)
fi
if [ -z "$APPLE_SIGNING_IDENTITY" ]; then
  echo "Developer ID Application の証明書が見つかりません。" >&2
  exit 1
fi
export APPLE_SIGNING_IDENTITY

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
bundle=src-tauri/target/universal-apple-darwin/release/bundle
app="$bundle/macos/Sate.app"
dmg="$bundle/dmg/Sate_${version}_universal.dmg"

# アプリの署名・公証・ステープルと、DMG の署名までは Tauri がする
pnpm install --frozen-lockfile
pnpm tauri build --target universal-apple-darwin --bundles app,dmg

# Tauri は DMG を公証しないので、ここでする
xcrun notarytool submit "$dmg" --wait \
  --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER"
xcrun stapler staple "$dmg"

codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"

echo "できました: $dmg"
shasum -a 256 "$dmg"
