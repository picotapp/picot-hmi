#!/bin/bash
# 既存システム風の PLC（HMI 06 の 12.1）を作る・送る
#   ./build.sh zip     program.zip を作り、プロジェクトの plc/legacy/ に ST 一式と一緒に置く（HMI 07 の 2 章）
#   ./build.sh upload  zip のあと、2 台目の OpenPLC（API 8444・Modbus 1503）に送り、運転する
# プロジェクトは PICOT_PROJECT（既定は picot-hmi/projects/tank）
set -euo pipefail
cd "$(dirname "$0")"
SRC=(../tank/plant.st legacy.st)
OUT=${PICOT_PROJECT:-$(realpath ../../..)/projects/tank}/plc/legacy
zip() {
  node ../build-zip.mjs . "${SRC[@]}"
  mkdir -p "$OUT/src" && rm -f "$OUT"/src/*.st
  cp "${SRC[@]}" "$OUT/src/" && cp program.zip "$OUT/"
  echo "→ $OUT"
}
case "${1:-}" in
  zip) zip ;;
  upload) zip && OPENPLC_API_PORT=8444 ../upload.sh "$OUT/program.zip" ;;
  *) sed -n 2,5p "$0"; exit 2 ;;
esac
