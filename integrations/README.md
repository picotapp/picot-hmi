# integrations：PLC（OpenPLC）と Node-RED につなぐ

PICOT HMI の画面を、シミュレーターではなく本物の PLC で動かすための一式です（フェーズ 3a、設計は HMI 06 の 10〜12 章）。記録とバックアップ（フェーズ 3b）は HMI 07。

画面定義・対応表・フロー・パラメーター・PLC に送ったプログラムは、**プロジェクトフォルダー**（`projects/tank/`）にあります。ここにあるのは、どのプロジェクトでも使う道具です。

```
標準：OpenPLC v4（Modbus 1502）⇄ Node-RED（1880、/ws/tank）       ⇄ デモ画面（3220、?source=ws）
        PICOT Blocks の ST           PlcBridge（判定は PLC・受付箱）
代行：OpenPLC v4（Modbus 1503）⇄ Node-RED（1880、/ws/tank-legacy）⇄ デモ画面（?source=ws&plc=legacy）
        既存システム風の ST          ProxyBridge（判定は Node-RED で Blocks の JS・許可リストに直接書く）
```

- 画面の部品・画面定義はシミュレーターのときと同じです。
- ブロックの出力を画面の属性に直す処理と、書き込みを受付箱の要求に直す処理は、`src/bridge` の 1 か所にあります。シミュレーターと Node-RED は同じものを使います。

## openplc/

| ファイル | 中身 |
|---|---|
| `compose.yaml` | OpenPLC Runtime v4.3.2 の Docker（コンテナ `picot-openplc`、127.0.0.1:8443・1502） |
| `build-zip.mjs` | ST → OpenPLC の `program.zip`（STruC++ 0.8.0。Modbus の番地を固定するダミーを足す） |
| `upload.sh` | `program.zip` を送って運転する |
| `tank/` | タンクのデモ。`build.sh gen・test・zip・upload`（zip はプロジェクトの `plc/tank/` に program.zip と ST 一式を置く） |
| `tank/plant.st` | タンクの模擬（流れ・機器の動き）。タンクのデモと既存システム風の PLC が使う |
| `legacy/` | 既存システム風の PLC（Blocks を使わない。PV ×10、REAL は下位ワードが先、警報ビット・受付箱・生存カウンター無し）。`build.sh upload` で 2 台目（API 8444・Modbus 1503）に送る |
| `tank/gen.mjs` | 番地の表（1 つの元）から ST の写し・`main.st`・`projects/tank/node-red/tank-blocks.json` を作る |
| `tank/trace.mts` | シミュレーターと同じ筋書きで ST を動かす試験（`test_tank.st`）を作る |
| `mbread.py`・`mbwrite.py`・`tank/mbtag.py` | Modbus で読む・書く（確認用） |
| `anamon/` ほか | Blocks の各ブロックを OpenPLC で確かめたときの `main.st` |

リポジトリの外に置くもの：
- OpenPLC のログイン情報：`OPENPLC_CREDENTIALS` にファイルの場所を入れる（中身は `OPENPLC_USER=…`・`OPENPLC_PASS=…`）。リポジトリには入れない。
- STruC++：`STRUCPP_TOOLS` に道具のフォルダーを入れる（0.8.0 で確かめた）。
- Blocks の ST：同梱の `vendor/picot-blocks/st`。`BLOCKS_ST` で場所を変えられます。

## node-red/

| ファイル | 中身 |
|---|---|
| `package.json` | Node-RED 4.1.18、node-red-contrib-modbus 5.45.2（このマシンの Node 20 で動く版） |
| `settings.js` | 127.0.0.1:1880。実行時のファイルは `.node-red/` |
| `settings.js` の `PICOT_PROJECT` | プロジェクトフォルダー（既定は `projects/tank`）。フロー・画面定義・対応表・記録はそこから読む・書く |
| `make-flows.mjs` → `<プロジェクト>/node-red/flows.json` | フロー。PLC の一覧は `picot-project.json` の connections。flows.json は手で直さず、make-flows.mjs を直して作り直す |
| `lib/picot-bridge.cjs` | `src/node`（`src/bridge`＋記録・プロジェクトフォルダー）を 1 つにしたもの（picot-hmi で `npm run build:bridge`。Git に入れない）。SQLite は better-sqlite3 12.11.1（Node 20 で動く版） |
| `check-live.mts` | 標準：動いている OpenPLC と Node-RED に WebSocket でつないで確かめる |
| `check-legacy.mts` | 代行：同じく既存システム風の PLC で確かめる（警報の判定・許可リスト・読み戻し） |
| `check-records.mts` | 記録：`a`（画面から・画面以外で変える）→ Node-RED を止めて変える → 起動して `b`（止まっていた間の変更・変更履歴とトレンドが戻るか） |

## 動かし方

```sh
# 1. OpenPLC 2 台（初回だけ。動いていれば不要。2 台目は初回に利用者を作る：HMI 06 の 12 章）
cd integrations/openplc && docker compose -p openplc up -d
# 2. ST を送る
integrations/openplc/tank/build.sh upload
integrations/openplc/legacy/build.sh upload
# 3. Node-RED
npm run build:bridge
cd integrations/node-red && npm install && npm start
# 4. 画面
npm run dev   # → http://localhost:3220/?source=ws（代行は &plc=legacy）
# 5. 確かめる（picot-hmi のフォルダーで）
npx vite-node integrations/node-red/check-live.mts [--trip]
npx vite-node integrations/node-red/check-legacy.mts [--trip]
```

## 記録とバックアップ（HMI 07）

- 記録は `<プロジェクト>/records/<接続>.db`（SQLite。Git・既定のバックアップに入れない）。事象（警報・操作・変更・インターロック・通信）とトレンド（10 秒）。
- 変更は「PLC の値が変わったこと」から取ります。画面から書いて PLC が採用したものは運転員・エンジニア、それ以外は「画面以外」。Node-RED を起動したとき・通信が戻ったときは、最後の値と突き合わせます。
- Node-RED を起動し直すと、変更履歴とトレンドは記録から戻ります。警報の一覧は PLC の今のビットから作り直します。

コマンド（picot-hmi で `npm run picot -- <コマンド> --project projects/tank`。動いている Node-RED につなぐ）：

```sh
picot save-params   [--conn legacy] [--yes]      # PLC の今の値 → params/parameters.json（差分を見てから）
picot load-params   [--conn legacy] [--yes]      # parameters.json → PLC（エンジニアの要求。採用は PLC）
picot backup        [--with-params] [--with-records]   # → <プロジェクト>/backups/<名前>_<日時>_<版>.zip
picot restore       <zip> <空のフォルダー>          # 目録のハッシュで確かめる
picot records       [--kind change] [--tag LIC-101] [--limit 30]
```

復元の手順：`restore` → `upload.sh <戻したフォルダー>/plc/tank/program.zip` → `PICOT_PROJECT=<戻したフォルダー> npm start` → `load-params`。

## 決まりごと

- Modbus の番地は**読むだけ**です。書くのは受付箱だけです。
  - 値（%MD0）を先に書き、そのあと Tag・Item・Writer・予備・Seq（%MW4〜8）を 1 回でまとめて書きます。
  - 例外はデモの筋書き（%MW20、%MW21）です。
- 書き込みは 1 件ずつ処理します。Ack が Seq に追いついたら結果を文にして画面に返します。2 秒で返事がなければ「応答しません」です。
- 次のどちらかになると通信断です。通信断の間の書き込みは断ります。
  - Modbus が 3 秒読めない
  - 生存カウンター（%MW0）が 3 秒変わらない
- 警報の一覧・変更履歴・オペレーションマーク・トレンドは Node-RED が持ちます。PLC は警報のビットだけを出します。

## 代行モード（HMI 06 の 12 章、基本設計 LG-1〜8）

- 警報・品質の判定は、PICOT Blocks の JS（PB_AnaMon・PB_BinMon）を Node-RED の中で動かして行います。
  - 判定の元は、Blocks の仕様書の 1 つだけです。標準は PLC の ST で、代行は Node-RED の JS で動かします。
  - 警報には「判定：Node-RED」と出ます。
- Node-RED は制御をしません（PID・インターロック・機器の指令は、既存の PLC のままです）。
- 書けるのは、対応表で `write` を付けた点だけです（3a は LIC-101 の SP と P-101 の運転指令）。
  - 許可していない操作は、画面にボタンが出ません。Node-RED に直接送られても断ります。
  - 書いたあとは読み戻し、読んだ値を画面に出します。
- 既存の PLC にない値（運転時間・開度・ファーストアウト）は「—」で出ます。
- 生存カウンターがないので、通信断は「3 秒読めない」だけで判断します。
