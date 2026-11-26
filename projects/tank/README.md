# projects/tank：タンクの液面制御（プロジェクトフォルダーの見本）

復元に要るものを、このフォルダー 1 つにまとめています（基本設計 7.3、HMI 07 の 2 章）。

| 場所 | 中身 |
|---|---|
| `picot-project.json` | 名前・画面定義・つなぐ PLC の一覧（標準 `tank`：Modbus 1502、代行 `legacy`：1503） |
| `screens/` | 画面定義・設定値・C&E 表 |
| `node-red/` | フロー（`flows.json`。`integrations/node-red/make-flows.mjs` が作る）、対応表 |
| `plc/` | PLC に送ったプログラム（`build.sh zip` が置く。Git に入れない・バックアップに入る） |
| `params/` | パラメーターセーブ（`picot save-params`）。標準は `parameters.json`、代行は `parameters-legacy.json` |
| `records/` | 記録（SQLite。Git・既定のバックアップに入れない） |
| `backups/` | `picot backup` の zip（Git に入れない） |

プロジェクトの版は、このフォルダーを最後に変えた Git のコミット（`params/` は含めない）。記録の各行・パラメーターセーブ・バックアップに付きます。
