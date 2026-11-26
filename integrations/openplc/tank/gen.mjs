#!/usr/bin/env node
/**
 * タンクのデモの番地の表（1 つの元）から、次の 3 つを作る（HMI 06 の 10.2）。
 *   1. tank_demo.st の「写し」の部分（ブロックの出力・設定 → 番地の像 W・R・D）… 印の間を書き換える
 *   2. main.st（OpenPLC に送る PROGRAM。番地の変数の宣言と、像からの写し）
 *   3. projects/tank/node-red/tank-blocks.json（Node-RED の対応表の元：タグ・項目 ⇄ 番地・型）
 *
 * 使い方：node gen.mjs
 *
 * 番地の決め方（10.2）：
 *   受付箱とシステム：%MW0〜31・%MD0〜15
 *   ブロック n（受付箱の宛先の番号）：%MW 32n〜32n+31（番号・ビット：INT・WORD）、%MD 16n〜16n+15（値：REAL・DINT）
 *   ブロックの中の並びは、各仕様書の Modbus の表の順から、要求の口を除き、番号と値に分けたもの
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const MAP_OUT = resolve(here, "../../../projects/tank/node-red/tank-blocks.json");

/** ビットを詰めて WORD にする式（C-5：SHL と OR） */
const pack = (...bits) => bits.map((b, i) => (i === 0 ? `BOOL_TO_WORD(${b})` : `SHL(BOOL_TO_WORD(${b}), ${i})`)).join(" OR ");

/**
 * ブロックの種類ごとの並び（各仕様書の Modbus の表）。[項目名, 領域, 式, 型]
 * 領域：W = %MW（INT・WORD）、M = %MD（REAL・DINT）。式の $fb はインスタンス、$cfg は設定、$in は入力の式
 */
const LAYOUT = {
  // PB_AnaMon 仕様書 10 章
  AnaMon: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["PV", "M", "$fb.PV", "REAL"], ["mA", "M", "$fb.mA", "REAL"],
    ["EuLo", "M", "$cfg.EuLo", "REAL"], ["EuHi", "M", "$cfg.EuHi", "REAL"], ["LimHH", "M", "$cfg.LimHH", "REAL"], ["LimH", "M", "$cfg.LimH", "REAL"],
    ["LimL", "M", "$cfg.LimL", "REAL"], ["LimLL", "M", "$cfg.LimLL", "REAL"], ["Hys", "M", "$cfg.Hys", "REAL"], ["FilterT", "M", "$cfg.FilterT", "REAL"],
    ["Inh", "W", "$cfg.Inh", "WORD"], ["SimValue", "M", "$cfg.SimValue", "REAL"],
  ],
  // PB_BinMon 仕様書 10 章（VAL：bit0 Active・1 InAct・2 In）
  BinMon: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["VAL", "W", pack("$fb.Active", "$fb.InAct", "$in"), "WORD"],
    ["OnDelay", "M", "$cfg.OnDelay", "REAL"], ["OffDelay", "M", "$cfg.OffDelay", "REAL"],
    ["Inh", "W", "$cfg.Inh", "WORD"], ["SimValue", "W", "BOOL_TO_WORD($cfg.SimValue)", "WORD"],
  ],
  // PB_DevCore 仕様書 12 章（VAL：bit0 Out・1 Target・2 on 側にいる・3 off 側にいる・4 FbOn・5 Intlk・6 Perm・7 FbOff）
  // bit2・3 はブロックが位置を出さないので State（1 on・0 off）から作る（動作中に端にいるときは 0。仮）
  DevCore: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["VAL", "W", pack("$fb.Out", "$fb.Target", "$fb.State = 1", "$fb.State = 0", "$fb.FbOn", "$fb.Intlk", "$fb.Perm", "$fb.FbOff"), "WORD"],
    ["State", "W", "INT_TO_WORD($fb.State)", "WORD"],
    ["Travel", "M", "$fb.Travel", "REAL"], ["Remain", "M", "$fb.Remain", "REAL"],
    ["RunHours", "M", "$cfg.RunHours", "DINT"], ["Starts", "M", "$cfg.Starts", "DINT"],
    ["MonTOn", "M", "$cfg.MonTOn", "REAL"], ["MonTOff", "M", "$cfg.MonTOff", "REAL"], ["StrokeT", "M", "$cfg.StrokeT", "REAL"], ["StatT", "M", "$cfg.StatT", "REAL"],
  ],
  // PB_Pid 仕様書 11 章（VAL：bit0 BkCas・1 トラッキング中・2 PV 異常）
  Pid: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["VAL", "W", pack("$fb.BkCas", "$fb.TrkOn", "($fb.DIAG AND 16#0004) <> 0"), "WORD"],
    ["PV", "M", "$fb.PV", "REAL"], ["SP", "M", "$fb.SP", "REAL"], ["MV", "M", "$fb.MV", "REAL"], ["BkSp", "M", "$fb.BkSp", "REAL"],
    ["PB", "M", "$cfg.PB", "REAL"], ["TI", "M", "$cfg.TI", "REAL"], ["TD", "M", "$cfg.TD", "REAL"], ["MvLo", "M", "$cfg.MvLo", "REAL"], ["MvHi", "M", "$cfg.MvHi", "REAL"],
  ],
  // PB_AnaOut 仕様書 11 章（VAL：bit0 BkOk・1 安全側・2 Act・3 PosUse）。In は調節計から受けた MV
  AnaOut: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["VAL", "W", pack("$fb.BkOk", "($fb.DIAG AND 16#0004) <> 0", "$cfg.Act = 1", "$cfg.PosUse"), "WORD"],
    ["In", "M", "$fb.In", "REAL"], ["OutPct", "M", "$fb.OutPct", "REAL"], ["Pos", "M", "$fb.Pos", "REAL"], ["Dev", "M", "$fb.Dev", "REAL"], ["mA", "M", "$fb.mA", "REAL"],
    ["DevLim", "M", "$cfg.DevLim", "REAL"], ["DevHys", "M", "$cfg.DevHys", "REAL"], ["DevT", "M", "$cfg.DevT", "REAL"], ["SafePct", "M", "$cfg.SafePct", "REAL"],
  ],
  // PB_Intlk 仕様書 10 章（VAL：bit0 Trip・1 ResetReady・2 ResetMode・3 FoEn・4〜5 ResetBy）
  Intlk: [
    ["STS", "W", "$fb.STS", "WORD"], ["MODE", "W", "$fb.MODE", "WORD"], ["ALM", "W", "$fb.ALM", "WORD"], ["DIAG", "W", "$fb.DIAG", "WORD"],
    ["VAL", "W", `${pack("$fb.Trip", "$fb.ResetReady", "$cfg.ResetMode = 1", "$cfg.FoEn")} OR SHL(INT_TO_WORD($cfg.ResetBy), 4)`, "WORD"],
    ["Cause", "W", "$fb.Cause", "WORD"], ["Raw", "W", "$fb.Raw", "WORD"], ["Mem", "W", "$fb.Mem", "WORD"], ["First", "W", "$fb.First", "WORD"],
    ["FirstNo", "W", "INT_TO_WORD($fb.FirstNo)", "WORD"],
    ["FirstTime", "M", "UDINT_TO_DINT($fb.FirstTime)", "DINT"],
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((k) => [`Delay${k}`, "M", `$cfg.Delay[${k}]`, "REAL"]),
  ],
};

/** タンクのデモのブロック（n は受付箱の宛先の番号。シミュレーターの登録順と同じ） */
const BLOCKS = [
  { n: 1, tag: "P-101", type: "DevCore", fb: "p101", cfg: "p101Cfg" },
  { n: 2, tag: "XV-101", type: "DevCore", fb: "xv101", cfg: "xv101Cfg" },
  { n: 3, tag: "LT-101", type: "AnaMon", fb: "lt101", cfg: "lt101Cfg" },
  { n: 4, tag: "TT-101", type: "AnaMon", fb: "tt101", cfg: "tt101Cfg" },
  { n: 5, tag: "PT-101", type: "AnaMon", fb: "pt101", cfg: "pt101Cfg" },
  { n: 6, tag: "LSHH-101", type: "BinMon", fb: "lshh101", cfg: "lshh101Cfg", in: "lsContact" },
  { n: 7, tag: "LIC-101", type: "Pid", fb: "lic101", cfg: "lic101Cfg" },
  { n: 8, tag: "IL-101", type: "Intlk", fb: "il101", cfg: "il101Cfg" },
  { n: 9, tag: "LV-101", type: "AnaOut", fb: "lv101", cfg: "lv101Cfg" },
];

/** 受付箱とシステム（PB_ReqDispatch 仕様書 9 章の並びから値を抜いたもの） */
const SYSTEM = [
  { field: "Alive", ref: "%MW0", dir: "read", expr: "disp.Alive", type: "INT" },
  { field: "BoxSTS", ref: "%MW1", dir: "read", expr: "disp.STS", type: "WORD" },
  { field: "BoxDIAG", ref: "%MW2", dir: "read", expr: "disp.DIAG", type: "WORD" },
  { field: "BoxTag", ref: "%MW4", dir: "write", type: "INT" },
  { field: "BoxItem", ref: "%MW5", dir: "write", type: "INT" },
  { field: "BoxWriter", ref: "%MW6", dir: "write", type: "INT" },
  { field: "BoxSeq", ref: "%MW8", dir: "write", type: "INT", note: "最後に書く（%MD0 の値 → %MW4〜8 を 1 回で）" },
  { field: "BoxAck", ref: "%MW10", dir: "read", expr: "disp.BoxAck", type: "INT" },
  { field: "BoxResult", ref: "%MW11", dir: "read", expr: "disp.BoxResult", type: "INT" },
  { field: "Scenario", ref: "%MW20", dir: "write", type: "WORD", note: "デモの筋書き（bit0 加熱・bit1 LT-101 の故障・bit2 LV-101 の固着）。模擬だけ" },
  { field: "Speed", ref: "%MW21", dir: "write", type: "INT", note: "デモの速さ（1〜10 倍。0 は 1 倍）。模擬だけ" },
  { field: "BoxValue", ref: "%MD0", dir: "write", type: "REAL", note: "先に書く" },
];

const mbAddr = (ref) => {
  const m = ref.match(/^%M([WD])(\d+)$/);
  return m[1] === "W" ? 1024 + Number(m[2]) : 2048 + 2 * Number(m[2]);
};

// ---- 表を作る ----
const rows = [];
for (const s of SYSTEM) rows.push({ tag: "$system", n: 0, ...s, modbus: mbAddr(s.ref) });
for (const b of BLOCKS) {
  let w = 32 * b.n;
  let m = 16 * b.n;
  for (const [field, area, expr, type] of LAYOUT[b.type]) {
    const ref = area === "W" ? `%MW${w++}` : `%MD${m++}`;
    rows.push({ tag: b.tag, n: b.n, block: `PB_${b.type}`, field, ref, modbus: mbAddr(ref), type, dir: "read",
      expr: expr.replaceAll("$fb", b.fb).replaceAll("$cfg", b.cfg).replaceAll("$in", b.in ?? "FALSE") });
  }
  if (w > 32 * b.n + 32 || m > 16 * b.n + 16) throw new Error(`${b.tag} が領域に入らない`);
}

// ---- 1. tank_demo.st の写し ----
const img = (r) => {
  const k = Number(r.ref.slice(3));
  if (r.ref.startsWith("%MW")) return `W[${k}] := ${r.type === "INT" ? `INT_TO_WORD(${r.expr})` : r.expr};`;
  return r.type === "REAL" ? `R[${k}] := ${r.expr};` : `D[${k}] := ${r.expr};`;
};
const adapter = rows.filter((r) => r.dir === "read").map((r) => `  ${img(r)}`).join("\n");
const demoPath = join(here, "tank_demo.st");
const demo = readFileSync(demoPath, "utf8");
const BEGIN = "(* ---- ここから gen.mjs が作る（手で直さない） ---- *)";
const END = "(* ---- ここまで gen.mjs が作る ---- *)";
const i0 = demo.indexOf(BEGIN);
const i1 = demo.indexOf(END);
if (i0 < 0 || i1 < 0) throw new Error("tank_demo.st に印が無い");
writeFileSync(demoPath, demo.slice(0, i0 + BEGIN.length) + "\n" + adapter + "\n" + demo.slice(i1));

// ---- 2. main.st ----
const vname = (r) => `A_${r.ref.slice(1)}`;
const decl = rows.map((r) => `  ${vname(r)} AT ${r.ref} : ${r.type};${r.tag !== "$system" ? `  (* ${r.tag} ${r.field} *)` : `  (* ${r.field} *)`}`).join("\n");
const copy = rows
  .filter((r) => r.dir === "read")
  .map((r) => {
    const k = Number(r.ref.slice(3));
    if (r.ref.startsWith("%MW")) return `${vname(r)} := ${r.type === "INT" ? `WORD_TO_INT(demo.W[${k}])` : `demo.W[${k}]`};`;
    return `${vname(r)} := ${r.type === "REAL" ? `demo.R[${k}]` : `demo.D[${k}]`};`;
  })
  .join("\n");
const main = `(*
 * タンクのデモ（OpenPLC v4 に送る PROGRAM）。gen.mjs が作る。手で直さない。
 * 番地：HMI 06 の 10.2。表は projects/tank/node-red/tank-blocks.json
 * dt 0.1 s（タスク 100 ms）× 速さ（%MW21）。インターロックの時刻は PLC の時計（NowReal）
 *)
PROGRAM Main
VAR
  demo : TankDemo;
  started : BOOL;
  nowReal : UDINT;
  speed : INT;
${decl}
END_VAR
(* PLC の時計（Unix 秒。CURRENT_DT はランタイムの OS の時計）。速さを変えても時刻は実時間 *)
nowReal := LINT_TO_UDINT(TIME_TO_LINT(CURRENT_DT() - DT#1970-01-01-00:00:00) / 1000);
(* デモの速さ（%MW21、1〜10 倍）。1 スキャンで進める時間を増やす。ST の比べ（test_tank.st）は dt 1.0 *)
speed := LIMIT(1, A_MW21, 10);
demo(dt := 0.1 * INT_TO_REAL(speed), Init := NOT started, Now0 := nowReal, NowReal := nowReal, Phase0 := 0.0,
  Heat := (A_MW20 AND 16#0001) <> 0, LtFault := (A_MW20 AND 16#0002) <> 0, ValveStuck := (A_MW20 AND 16#0004) <> 0,
  BoxSeq := A_MW8, BoxTag := A_MW4, BoxItem := A_MW5, BoxValue := A_MD0, BoxWriter := A_MW6);
started := TRUE;
${copy}
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
`;
writeFileSync(join(here, "main.st"), main);

// ---- 3. 対応表の元 ----
writeFileSync(MAP_OUT, JSON.stringify({
  note: "タンクのデモの番地の表（HMI 06 の 10.2）。gen.mjs が作る。手で直さない。Modbus の番地は保持レジスタの番号（0 始まり）、REAL・DINT は 2 ワードで上位が先",
  wordOrder: "high_word_first",
  rows: rows.map(({ expr, ...r }) => r),
}, null, 2) + "\n");

console.log(`${rows.length} 行：tank_demo.st の写し ${rows.filter((r) => r.dir === "read").length} 行、main.st、${MAP_OUT}`);
