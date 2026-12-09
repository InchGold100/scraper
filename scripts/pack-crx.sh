#!/bin/bash
# 打包 CRX（企业策略静默安装用）。首次打包生成 dist.pem 私钥，
# 之后必须用同一私钥打包以保持扩展 ID 不变。
set -e
cd "$(dirname "$0")/.."

npm run build

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -x "$CHROME" ] || CHROME=$(command -v google-chrome || command -v chromium || true)
if [ -z "$CHROME" ] || [ ! -x "$CHROME" ]; then
  echo "未找到 Chrome，请改用 chrome://extensions 页面的「打包扩展程序」手动打包"
  exit 1
fi

TMP_PROFILE="$(mktemp -d)"
PEM="$(pwd)/dist.pem"
ARGS=(--user-data-dir="$TMP_PROFILE" --pack-extension="$(pwd)/dist")
if [ -f "$PEM" ]; then
  ARGS+=(--pack-extension-key="$PEM")
  echo "使用已有密钥 dist.pem（保持扩展 ID 不变）"
else
  echo "首次打包：将生成 dist.pem，请妥善保存备份，丢失后无法发布更新"
fi
"$CHROME" "${ARGS[@]}" >/dev/null 2>&1 || true
rm -rf "$TMP_PROFILE"

if [ -f dist.crx ]; then
  echo "打包完成: $(pwd)/dist.crx"
else
  echo "命令行打包未成功（新版 Chrome 可能已移除 --pack-extension），请改用 chrome://extensions 手动打包"
  exit 1
fi
