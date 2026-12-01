#!/usr/bin/env bash
# 启动 Prism Bridge 与附件预览服务
set -euo pipefail
cd "$(dirname "$0")"

TOKEN_FILE=".prism-bridge-token"
if [ ! -s "$TOKEN_FILE" ]; then
    node -e "console.log(require('crypto').randomBytes(16).toString('hex'))" > "$TOKEN_FILE"
fi

THUMB="tools/prismthumb"
if [ ! -x "$THUMB" ]; then
    echo "编译 QuickLook 缩略图工具..."
    swiftc -O tools/prismthumb.swift -o "$THUMB" || {
        echo "警告：prismthumb 编译失败，上传后无法生成预览" >&2
    }
fi

mkdir -p storage/assets storage/images storage/renders

export PRISM_BRIDGE_URL="${PRISM_BRIDGE_URL:-http://127.0.0.1:${PRISM_BRIDGE_PORT:-52300}}"

node prism-bridge.mjs &
BRIDGE_PID=$!
node server.mjs &
SERVER_PID=$!

trap 'kill $BRIDGE_PID $SERVER_PID 2>/dev/null || true' INT TERM
echo "Bridge PID=$BRIDGE_PID  Server PID=$SERVER_PID"
echo "打开 http://127.0.0.1:${PRISM_PORT:-8899}/"
wait
