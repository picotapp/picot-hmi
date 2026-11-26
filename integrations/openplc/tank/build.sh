#!/bin/bash
# タンクのデモ（HMI 06 の 10 章）を作る・試す・OpenPLC に送る
#   ./build.sh gen     番地の表から tank_demo.st の写し・main.st・projects/tank/node-red/tank-blocks.json を作り直す
#   ./build.sh test    シミュレーターと同じ筋書きで比べる（trace.mts → test_tank.st → STruC++ の試験）
#   ./build.sh zip     program.zip を作り、プロジェクトの plc/tank/ に ST 一式と一緒に置く（HMI 07 の 2 章）
#   ./build.sh upload  zip のあと、プロジェクトの program.zip を OpenPLC に送り、運転する
# プロジェクトは PICOT_PROJECT（既定は picot-hmi/projects/tank）
# Blocks の ST は同梱の vendor/picot-blocks/st（BLOCKS_ST で変えられる）
set -euo pipefail
cd "$(dirname "$0")"
HERE=$(pwd)
REPO=$(realpath ../../..)
BLOCKS_ST=${BLOCKS_ST:-$(realpath "$REPO/vendor/picot-blocks/st")}
STRUCPP=${STRUCPP:-strucpp}
SRC=("$BLOCKS_ST"/PB_Common.st "$BLOCKS_ST"/PB_AnaMon.st "$BLOCKS_ST"/PB_BinMon.st "$BLOCKS_ST"/PB_DevCore.st
     "$BLOCKS_ST"/PB_Pid.st "$BLOCKS_ST"/PB_AnaOut.st "$BLOCKS_ST"/PB_Intlk.st "$BLOCKS_ST"/PB_ReqDispatch.st "$HERE/plant.st" "$HERE/tank_demo.st")
OUT=${PICOT_PROJECT:-$REPO/projects/tank}/plc/tank
zip() {
  node ../build-zip.mjs . "${SRC[@]}" main.st
  mkdir -p "$OUT/src" && rm -f "$OUT"/src/*.st
  cp "${SRC[@]}" main.st "$OUT/src/" && cp program.zip "$OUT/"
  echo "→ $OUT"
}

case "${1:-}" in
  gen) node gen.mjs ;;
  test)
    (cd "$REPO" && npx vite-node integrations/openplc/tank/trace.mts)
    "$STRUCPP" "${SRC[@]}" --test test_tank.st ;;
  zip) zip ;;
  upload) zip && ../upload.sh "$OUT/program.zip" ;;
  *) sed -n 2,8p "$0"; exit 2 ;;
esac
