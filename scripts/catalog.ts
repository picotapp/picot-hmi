/**
 * 部品カタログ（ai/02_部品カタログ.md）を作る（HMI 08 の 3.2）。AI に基本設計の代わりに渡す。
 * テンプレート（src/core/templates.ts）・Schema（schema/screen.schema.json）・表示の範囲（validate.ts の FOOTPRINT）から作るので、手で直さない。
 * 使い方：npm run catalog（テストが、作り直した中身とファイルが同じかを確かめる）
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import schema from "../schema/screen.schema.json";
import { BUILTIN_TEMPLATES, TemplateRegistry } from "../src/core/templates";
import { FOOTPRINT } from "../src/core/validate";
import settings from "../projects/tank/screens/04_設定値.json";

type Prop = { type?: string; enum?: unknown[]; const?: unknown; $ref?: string; description?: string; minimum?: number; maximum?: number; exclusiveMinimum?: number; properties?: Record<string, Prop> };
type Obj = { required?: string[]; properties: Record<string, Prop> };
const defs = (schema as unknown as { $defs: Record<string, Obj & Prop> }).$defs;

const WRITER_JA = { block: "ブロック（PLC）", operator: "運転員", engineer: "エンジニア", program: "プログラム" } as const;

/** テンプレートごとの使い方（Schema と画面作成基準 4.1 から。ここだけ手で書く） */
const USE: Record<string, { what: string; symbol: string; params?: string; note?: string }> = {
  AnalogInput: { what: "アナログの計器（液面・温度・圧力・流量などの伝送器）。値・単位・アナログ表示（バー）を出す。警報は PLC が判定する", symbol: "fieldInstrument（tap で測る場所とつなぐ）", params: "analogParams" },
  DigitalInput: { what: "接点の計器（液面スイッチ・圧力スイッチなど）。動作／正常を文字で出す", symbol: "fieldInstrument（tap で測る場所とつなぐ）", params: "digitalParams" },
  PidController: {
    what: "PID 調節計。PV・SP・MV・モードを出す。出力の調節弁は instances に書かず、layout に controlValve（of にこの PID のタグ）として置く",
    symbol: "controllerInstrument。出力弁は controlValve",
    params: "pidParams",
  },
  DiscreteDevice: { what: "オンオフ機器の共通の親。直接は使わない（Pump か OnOffValve を使う）", symbol: "—" },
  Pump: {
    what: "運転／停止する回転機（DiscreteDevice の子）。ポンプ・圧縮機・ブロワー・撹拌機。運転／停止・動作中・異常・現場／遠方",
    symbol: "pump（渦巻きポンプ）・compressor（圧縮機）・blower（ブロワー）・agitator（撹拌機。槽の上に置くと軸と羽根が下に 150 伸びる。タグは右に出る）",
    params: "deviceParams",
  },
  OnOffValve: { what: "オンオフ弁・遮断弁（DiscreteDevice の子）。開／閉・動作中・異常", symbol: "onOffValve。本体の形は layout の body（gate・ball・butterfly・threeWay。三方弁は 3 つめの口が下に出て、タグは右に出る）", params: "deviceParams" },
  Interlock: { what: "インターロック。instances には書かない。C&E表を interlocks に形式変換する", symbol: "—（画面には IL の印が機器に付く）" },
};

const typeText = (p: Prop): string => {
  if (p.$ref) {
    const name = p.$ref.split("/").pop()!;
    if (name === "priority") return "整数 1〜10";
    if (name === "alarm") return "{ limit: 数値, priority: 1〜10 }";
    if (name === "change") return "{ warn: 数値, max?: 数値 }";
    return name;
  }
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((e) => JSON.stringify(e)).join(" / ");
  if (p.properties) return `{ ${Object.keys(p.properties).join(", ")} }`;
  const lim = [p.minimum !== undefined && `${p.minimum} 以上`, p.exclusiveMinimum !== undefined && `${p.exclusiveMinimum} より大`, p.maximum !== undefined && `${p.maximum} 以下`].filter(Boolean).join("・");
  const t = { string: "文字列", number: "数値", integer: "整数", boolean: "true / false", object: "オブジェクト", array: "配列" }[p.type ?? ""] ?? p.type ?? "";
  return lim ? `${t}（${lim}）` : t;
};
const desc = (p: Prop) => {
  const ref = p.$ref ? (defs[p.$ref.split("/").pop()!] as Prop | undefined) : undefined;
  return (p.description ?? ref?.description ?? "").replace(/\|/g, "／");
};
const table = (o: Obj) =>
  ["| 項目 | 必須 | 形 | 説明 |", "|---|---|---|---|", ...Object.entries(o.properties).map(([k, p]) => `| \`${k}\` | ${o.required?.includes(k) ? "○" : ""} | ${typeText(p)} | ${desc(p)} |`)].join("\n");

export function buildCatalog(): string {
  const reg = new TemplateRegistry();
  const out: string[] = [];
  out.push(
    "# 部品カタログ（自動生成）",
    "",
    "このファイルは `npm run catalog` が作る。手で直さない。元：`src/core/templates.ts`・`schema/screen.schema.json`・`src/core/validate.ts`。",
    "AI に画面定義を作らせるとき、基本設計の代わりにこれを渡す（`01_画面生成プロンプト.md`）。",
    "",
    "## 0. 画面の大きさ（設定値 04_設定値.json）",
    "",
    `- 論理座標 ${settings.screen.canvas.width}×${settings.screen.canvas.height}。上にヘッダー（y 0〜${settings.screen.header.y + settings.screen.header.height}）、下に警報バナー（y ${settings.screen.processArea.y + settings.screen.processArea.height}〜${settings.screen.canvas.height}）`,
    `- プロセス図の領域：x ${settings.screen.processArea.x}〜${settings.screen.processArea.x + settings.screen.processArea.width}、y ${settings.screen.processArea.y}〜${settings.screen.processArea.y + settings.screen.processArea.height}。機器・タンクの表示はこの中に収める`,
    `- 座標は ${settings.screen.processArea.grid} 刻み（機器の中心・タンクの左上）。1 画面の機器（instances）は ${settings.screen.maxInstances} 個まで`,
    `- フェースプレート（幅 ${settings.screen.faceplate.width}）は機器の反対側の端に開くので、機器は画面の左右どちらに置いてもよい`,
    "",
    "## 1. テンプレート",
    "",
    "画面定義の `instances[].template` に書けるのは、Schema の一覧にあるもの：" + (schema.$defs.instance.properties.template.enum as string[]).map((t) => `\`${t}\``).join("・"),
    "",
  );
  for (const t of BUILTIN_TEMPLATES) {
    const u = USE[t.name];
    const r = reg.resolve(t.name);
    out.push(`### ${t.name}${t.parent ? `（親：${t.parent}）` : ""}`, "", u?.what ?? "", "", `- シンボル：${u?.symbol ?? "—"}`, `- フェースプレート：${r.faceplate}`);
    const ops = r.attributes.filter((a) => a.writer === "operator").map((a) => a.name);
    const eng = r.attributes.filter((a) => a.writer === "engineer").map((a) => a.name);
    if (ops.length) out.push(`- 運転員が書く属性：${ops.join("・")}`);
    if (eng.length) out.push(`- エンジニアが書く属性：${eng.join("・")}`);
    out.push(`- 属性（全部）：${r.attributes.map((a) => `${a.name}（${WRITER_JA[a.writer]}）`).join("、")}`, "");
    if (u?.params) out.push(`\`params\`：`, "", table(defs[u.params]), "");
  }

  out.push("## 2. 配置（layout）", "", table(defs.layout), "", "### シンボルの表示の範囲", "", "中心 (x, y) から、値・バー・タグの文字まで含めて描く範囲。**この四角どうし・タンクと重ならないように置く**（検査 C-3）。プロセス図の領域からもはみ出さない。", "", "| シンボル | 左 | 上 | 右 | 下 |", "|---|---|---|---|---|");
  for (const [k, b] of Object.entries(FOOTPRINT)) out.push(`| \`${k}\` | x${b[0]} | y${b[1]} | x+${b[2]} | y+${b[3]} |`);
  out.push(
    "",
    "## 3. タンク・配管・信号線（statics）",
    "",
    table(defs.static),
    "",
    "- `vessel`：x・y・width・height が必須。`shape` で形（tank 縦型・drum 横型・column 塔・heatExchanger 熱交換器）。`levelFrom` に液面の AnalogInput のタグ。`ports` に口の名前と座標（例：`\"inlet\": [700, 340]`）。名前は容器の上の真ん中に出る（ほかの機器と重ねない）",
    "- `pipe`（配管）・`signal`（制御の信号。破線）：from・to が必須。つなぐ先はタグ（シンボルの中心）、`タンクID.口の名前`、または `{x, y}`（画面の端の受入元・払い出し先など）",
    "- `via`：曲がり角。from → via → to の各区間は水平か垂直（検査 C-4）",
    "- 合流・分岐（ヘッダー）：枝の配管の `to`（または `from`）を幹の配管の上の点 `{x, y}` にし、`joinTo`（または `joinFrom`）に幹の配管の id を書く",
    "- `arrow: true` で流れの矢印、`lineNo` で P&ID のライン番号を出せる",
    "- 配管の名前（`label`）は、座標 `{x, y}` で指した端（無ければ終点）に出る。端の区間が横なら線の上（始点なら右へ、終点なら左へ伸びる）、縦なら線の右。機器・容器と重ならないよう、端を離して置く（検査 C-3）",
    "- **弁には左右から水平につなぐ**（弁の形は左右に配管がつながる。上下に出すときは弁の横に曲がり角を置く。三方弁の下の口だけ縦でよい）（検査 C-4）",
    "- **線（配管・信号線・取り出し線）は、計器の値・バー・トレンド（丸の右 x+38〜x+190、y-30〜y+58。調節計は y-60〜y+82）と、機器・弁のタグ・状態の文字の上を通らない**。自分につながる線でも同じ。計器の取り出し線は、丸の左・上・下から出す（右は値がある）。ほかの機器の本体と容器の中・容器の名前の上も通らない（検査 C-4）",
    "",
    "## 4. インターロック（interlocks）",
    "",
    table(defs.interlock),
    "",
    "- `causes[].condition`：" + (defs.interlock.properties.causes as unknown as { items: Obj }).items.properties.condition.description,
    "- `actions[].action`：close（閉）・open（開）・stop（停止）・start（起動）",
    "- C&E表の形式変換だけを行う。原因・動作を足さない・減らさない（検査 C-10）",
    "",
  );
  return out.join("\n");
}

if (process.argv.includes("--write")) {
  const path = fileURLToPath(new URL("../ai/02_部品カタログ.md", import.meta.url));
  writeFileSync(path, buildCatalog());
  console.log(`書きました：${path}`);
}
