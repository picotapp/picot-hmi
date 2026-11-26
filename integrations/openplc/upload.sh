#!/bin/bash
# program.zip を OpenPLC Runtime v4（compose.yaml のコンテナ）に送り、コンパイル → 運転まで待つ
# 使い方：./upload.sh <program.zip>
set -euo pipefail
ZIP=$(realpath "$1")
cd "$(dirname "$0")"
# ログイン情報はリポジトリの外（OPENPLC_CREDENTIALS にファイルの場所を入れる）
. "${OPENPLC_CREDENTIALS:?OPENPLC_CREDENTIALS にログイン情報のファイルの場所を入れてください}"
API=https://127.0.0.1:${OPENPLC_API_PORT:-8443}/api  # 既存システム風の PLC は 8444
TOK=$(curl -sk -X POST $API/login -H 'Content-Type: application/json' \
  -d "{\"username\":\"$OPENPLC_USER\",\"password\":\"$OPENPLC_PASS\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')
H="Authorization: Bearer $TOK"
curl -sk -X POST $API/upload-file -H "$H" -F "file=@$ZIP" > /dev/null
for i in $(seq 1 200); do
  r=$(curl -sk $API/compilation-status -H "$H")
  s=$(echo "$r" | python3 -c 'import sys,json;print(json.load(sys.stdin)["status"])')
  [ "$s" = SUCCESS ] || [ "$s" = FAILED ] && break
  sleep 3
done
echo "compile: $s"
if [ "$s" != SUCCESS ]; then echo "$r" | python3 -c 'import sys,json;print("\n".join(l for l in json.load(sys.stdin)["logs"] if "DEBUG" not in l))' | tail -30; exit 1; fi
sleep 2
curl -sk $API/start-plc -H "$H" > /dev/null; sleep 2
curl -sk $API/status -H "$H"; echo
curl -sk $API/runtime-logs -H "$H" | python3 -c 'import sys,json;[print(l["level"],l["message"][:200]) for l in json.load(sys.stdin)["runtime-logs"][-5:]]'
