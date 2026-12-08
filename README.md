# picot-hmi（部品ライブラリ v0.1）

ISA-101 の考え方に沿ったオブジェクト指向の HMI 部品。TypeScript ＋ Lit（Web Components）。
仕様は `spec/`（基本設計、画面作成基準、C&E表の橋渡し）、AI 生成のプロンプトは `ai/`。タンクのデモの画面定義・設定値・C&E 表・対応表・フローは、プロジェクトフォルダー `projects/tank/`（記録とバックアップの単位。`integrations/README.md`）。

ブラウザで動くデモ（タンク液面制御）と解説は PICOT のページ（https://picotapp.com/picot-hmi ）にあります。

## 注意（必ずお読みください）

- **安全計装（SIS）や安全機能には使わないでください。** このライブラリは監視と操作のための画面部品であり、安全機能としての評価・認証を受けていません。
- 同梱のシミュレーター（`src/sim/`）はデモ用の仮のロジックです。数値・PID・インターロックは実プラントで検証していません。
- 「ISA-101 準拠」ではなく、「ISA-101 の考え方に沿った」部品です（`spec/03_画面作成基準.md` §10）。
- ライセンスは MIT（無保証）。同梱の PICOT Blocks（`vendor/picot-blocks/`）も MIT。lit は BSD-3-Clause（`THIRD_PARTY_NOTICES.md`）。

## 使い方

```bash
npm install
npm run dev        # デモ（http://localhost:3220）
npm test           # 単体テスト（中核・シミュレーター）
npm run build      # 型チェック＋デモのビルド
```

```html
<picot-hmi-screen></picot-hmi-screen>
<script type="module">
  import { TankSimulator } from "picot-hmi";
  const el = document.querySelector("picot-hmi-screen");
  el.definition = screenJson;   // 画面定義 JSON
  el.settings = settingsJson;   // 設定値 JSON
  el.source = new TankSimulator(screenJson);  // 実機では Node-RED のデータ源に差し替える
</script>
```

## 構成

| ファイル | 内容 | 仕様 |
|---|---|---|
| `src/core/types.ts` | 属性・データ源・画面定義の型 | 基本設計 §2・§3・§4 |
| `src/core/templates.ts` | テンプレートと継承、書き込み権限 | O-1、O-3 |
| `src/core/settings.ts` | テーマ、優先度→表示クラス、小数桁 | 設定値、2.4、N-2 |
| `src/core/ce.ts` | C&E表（CSV）→ interlocks、突き合わせ | 05_インターロック定義_CE表.md、C-10 |
| `src/core/validate.ts` | 画面定義の機械検査 | 画面作成基準 §9（C-1〜C-10） |
| `src/core/memorySource.ts` | データ源の土台（購読、通信断） | DS-1 |
| `src/sim/tankSimulator.ts` | タンク液面制御の模擬（PLC の代わり：警報・PID・インターロック・書き込みの調停） | H-1、H-4〜H-7、IL-P1〜P3 |
| `src/components/symbols.ts` | 部品の絵（警報マーク、アナログ表示、計器の丸、ポンプ・弁など） | §4、§5、§5.1 |
| `src/components/hmi-screen.ts` | `<picot-hmi-screen>`：画面全体 | §3、OP-1 |
| `src/components/faceplate.ts` | `<picot-faceplate>`：DCS 型フェースプレート、インターロック表示、確認ダイアログ | G-4〜G-6、OP-2〜OP-5 |

## 未対応（次の段階）

- ISA-101 の解説ピン（PICOT サイトのデモ用。フェーズ2）
- Node-RED のデータ源とパッケージ（フェーズ3）
- 画面定義の JSON Schema ファイル（検査は `validate.ts` で実装済み）
- インターロックの AND 条件・多数決（2oo3）

ライセンスは MIT（`LICENSE`）。npm には公開していません（`package.json` の `private: true`）。

## 商標

このリポジトリに出てくる Modbus、OpenPLC、Node-RED、STruC++、Rockwell Automation、Microsoft Excel は、それぞれの権利者の商標または登録商標です。このソフトウェアは各社の製品と関係がなく、各社が認めたものでもありません。仕様書の中の各社の製品への言及は、公開されているマニュアルを読んで確かめたもので、出典（文書番号・章）を書いています。同梱の PICOT Blocks（`vendor/picot-blocks`）に出てくるものは、その README の商標の節を見てください。
