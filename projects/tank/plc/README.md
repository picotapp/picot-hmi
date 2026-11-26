# plc/：PLC に送ったプログラム

`integrations/openplc/tank/build.sh zip`・`legacy/build.sh zip` が、ここに置きます（Git には入れず、バックアップには入ります）。

| フォルダー | 中身 |
|---|---|
| `tank/` | 標準（Blocks の PLC）。`program.zip`（OpenPLC v4 に送るもの）と `src/`（使った ST 一式） |
| `legacy/` | 代行の試験用の、既存システム風の PLC。同じく `program.zip` と `src/` |

バックアップから戻したときは、ここの `program.zip` をそのまま送ります。

```sh
integrations/openplc/upload.sh <戻したフォルダー>/plc/tank/program.zip
OPENPLC_API_PORT=8444 integrations/openplc/upload.sh <戻したフォルダー>/plc/legacy/program.zip
```
