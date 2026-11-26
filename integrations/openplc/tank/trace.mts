/**
 * シミュレーター（JS）で筋書きを動かして記録し、ST のタンクのデモ（TankDemo）を同じ筋書きで動かす
 * STruC++ の試験ファイル（test_tank.st）を作る（HMI 06 の 10.3）。
 *
 * 使い方（picot-hmi のフォルダーで）：npx vite-node integrations/openplc/tank/trace.mts
 *
 * 期待値はシミュレーターの値。ブロック単体のテストベクタ（仕様書から手で起こす）とは別の、つないだときの確認。
 * ST 側の値は番地の像（W・R・D）から読む（番地の表 tank-blocks.json を通すので、写しのコードも確かめる）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TankSimulator } from "../../../src/sim/tankSimulator";

const here = fileURLToPath(new URL(".", import.meta.url));
const screen = JSON.parse(readFileSync(new URL("../../../projects/tank/screens/02_画面定義例_タンク液面制御.json", import.meta.url), "utf8"));
const map = JSON.parse(readFileSync(new URL("../../../projects/tank/node-red/tank-blocks.json", import.meta.url), "utf8"));

const start = new Date(2026, 10, 22, 14, 30, 0);
const now0 = Math.floor(start.getTime() / 1000);
const phase0 = (start.getTime() / 7000) % (2 * Math.PI);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sim: any = new TankSimulator(screen, { start });

/** 番地の表から、タグ・項目の像の式（d.W[k] など） */
function img(tag: string, field: string): { expr: string; type: string } {
  const r = map.rows.find((x: { tag: string; field: string }) => x.tag === tag && x.field === field);
  if (!r) throw new Error(`${tag}.${field} が番地の表に無い`);
  const k = Number(r.ref.slice(3));
  if (r.ref.startsWith("%MW")) return { expr: `d.W[${k}]`, type: "W" };
  return { expr: r.type === "REAL" ? `d.R[${k}]` : `d.D[${k}]`, type: r.type };
}

/** 比べる値：[名前, ST の式, JS の値, 比べ方（許容誤差 or "eq" or "bit0"）] */
function snapshot(): [string, string, number, number | "eq" | "bit0"][] {
  const ai = sim.ai;
  const dev = sim.devs;
  return [
    ["Level", "d.Level", sim.level, 0.02],
    ["Temp", "d.Temp", sim.temp, 0.01],
    ["Press", "d.Press", sim.pressure(), 0.001],
    ["LT.PV", img("LT-101", "PV").expr, ai["LT-101"].fb.PV, 0.02],
    ["LT.ALM", img("LT-101", "ALM").expr, ai["LT-101"].fb.ALM, "eq"],
    ["TT.ALM", img("TT-101", "ALM").expr, ai["TT-101"].fb.ALM, "eq"],
    ["PT.ALM", img("PT-101", "ALM").expr, ai["PT-101"].fb.ALM, "eq"],
    ["LT.STS", img("LT-101", "STS").expr, ai["LT-101"].fb.STS, "eq"],
    ["LSHH.Active", img("LSHH-101", "VAL").expr, sim.di["LSHH-101"].fb.Active ? 1 : 0, "bit0"],
    ["LIC.MV", img("LIC-101", "MV").expr, sim.pids["LIC-101"].cfg.MV, 0.05],
    ["LIC.SP", img("LIC-101", "SP").expr, sim.pids["LIC-101"].cfg.SP, 0.0001],
    ["LIC.MODE", img("LIC-101", "MODE").expr, sim.pids["LIC-101"].cfg.Mode, "eq"],
    ["LV.OutPct", img("LV-101", "OutPct").expr, sim.aos["LV-101"].fb.OutPct, 0.05],
    ["LV.BkOk", img("LV-101", "VAL").expr, sim.aos["LV-101"].fb.BkOk ? 1 : 0, "bit0"],
    ["LV.Pos", img("LV-101", "Pos").expr, sim.aos["LV-101"].fb.Pos, 0.05],
    ["LV.ALM", img("LV-101", "ALM").expr, sim.aos["LV-101"].fb.ALM, "eq"],
    ["P101.State", img("P-101", "State").expr, dev["P-101"].fb.State, "eq"],
    ["P101.Starts", img("P-101", "Starts").expr, dev["P-101"].cfg.Starts, "eq"],
    ["XV101.State", img("XV-101", "State").expr, dev["XV-101"].fb.State, "eq"],
    ["XV101.ALM", img("XV-101", "ALM").expr, dev["XV-101"].fb.ALM, "eq"],
    ["IL.Trip", img("IL-101", "VAL").expr, sim.ilb["IL-101"].fb.Trip ? 1 : 0, "bit0"],
    ["IL.Cause", img("IL-101", "Cause").expr, sim.ilb["IL-101"].fb.Cause, "eq"],
    ["IL.FirstNo", img("IL-101", "FirstNo").expr, sim.ilb["IL-101"].fb.FirstNo, "eq"],
    ["IL.FirstTime", img("IL-101", "FirstTime").expr, sim.ilb["IL-101"].fb.FirstTime, "eq"],
  ];
}

// ---- 筋書き ----
const PORT: Record<string, number> = { "P-101": 1, "XV-101": 2, "LIC-101": 7, "IL-101": 8, "LV-101": 9 };
type Ev = { t: number; kind: "heat" | "fault" | "stuck"; on: boolean } | { t: number; kind: "req"; tag: string; item: number; value: number; result: number };
const events: Ev[] = [];
const checks: { t: number; vals: ReturnType<typeof snapshot> }[] = [];
let t = 0;
let tripAt = -1;
let readyAt = -1;
let resetAt = -1;
let endAt = Infinity;
const req = (tag: string, item: number, value: number) => {
  const result = sim.request(tag, item, value, "operator");
  events.push({ t, kind: "req", tag, item, value, result });
};
checks.push({ t: 0, vals: snapshot() });
while (t < endAt && t < 6000) {
  sim.step(1);
  t++;
  const il = sim.ilb["IL-101"].fb;
  if (tripAt < 0 && il.Trip) tripAt = t;
  if (tripAt > 0 && readyAt < 0 && il.ResetReady) readyAt = t;
  // 比べるのは出来事を入れる前（JS は故障を入れた瞬間に伝送器だけ時間 0 で動かし直すが、ST は次のスキャンから効くため）
  const due = (x: number) => t === x;
  if (t % 10 === 0 || [120, 400, 430, 440, 480, 500, 529, 530, 531, 560, tripAt + 60, readyAt + 10, resetAt + 10].some(due)) checks.push({ t, vals: snapshot() });
  // 時刻ごとの出来事（その時刻のステップの後、次のステップの前に入れる）
  if (t === 120) { sim.setHeat(true); events.push({ t, kind: "heat", on: true }); }
  if (t === 400) { sim.setTransmitterFault(true); events.push({ t, kind: "fault", on: true }); }
  if (t === 430) { sim.setTransmitterFault(false); events.push({ t, kind: "fault", on: false }); }
  if (t === 480) { sim.setValveStuck(true); events.push({ t, kind: "stuck", on: true }); } // LV-101 の固着（開度の偏差の警報）
  if (t === 560) { sim.setValveStuck(false); events.push({ t, kind: "stuck", on: false }); }
  if (t === 440) req("LIC-101", 1, 1); // AUT に戻す（PV 異常で MAN に落ちていた）
  if (t === 500) { req("LIC-101", 1, 0); req("LIC-101", 3, 5); } // 払い出しを絞って液面を上げる
  if (tripAt > 0 && t === tripAt + 60) req("LIC-101", 1, 1); // AUT にして液面を下げる
  if (readyAt > 0 && t === readyAt + 10) { req("IL-101", 1, 1); resetAt = t; } // リセット
  if (resetAt > 0 && t === resetAt + 10) { req("P-101", 1, 1); req("XV-101", 1, 1); endAt = t + 300; } // 受入を戻す
}
if (tripAt < 0 || resetAt < 0) throw new Error(`筋書きが進まなかった（トリップ ${tripAt}、リセット ${resetAt}）`);

// ---- ST の試験ファイル ----
const real = (v: number) => (Number.isInteger(v) ? `${v}.0` : String(Number(v.toPrecision(9))));
const L: string[] = [];
L.push("(*");
L.push(" * タンクのデモ（TankDemo）をシミュレーターと同じ筋書きで動かす。trace.mts が作る。手で直さない。");
L.push(` * 筋書き：120 s 加熱、400〜430 s LT-101 の故障、440 s LIC AUT、480〜560 s LV-101 の固着、500 s LIC MAN・MV 5 %、${tripAt} s IL-101 トリップ、`);
L.push(` *        ${tripAt + 60} s LIC AUT、${readyAt} s リセット可、${resetAt} s リセット、${resetAt + 10} s P-101 起動・XV-101 開、${endAt} s 終わり`);
L.push(" * 期待値はシミュレーター（JS）の値。許容誤差は REAL と倍精度の差が積み重なる分");
L.push(" *)");
L.push("TEST 'TANK-01 same as simulator'");
L.push("  VAR");
L.push("    d : TankDemo;");
L.push("    k : DINT;");
L.push("    seq : INT;");
L.push("  END_VAR");
L.push(`  d(Init := TRUE, dt := 1.0, Now0 := ${now0}, Phase0 := ${real(phase0)}, Heat := FALSE, LtFault := FALSE, BoxSeq := 0, BoxTag := 0, BoxItem := 0, BoxValue := 0.0, BoxWriter := 0);`);
L.push("  d(Init := FALSE);");
L.push("  k := 0;");
L.push("  WHILE (NOT d.Started) AND (k < 50) DO");
L.push("    d();");
L.push("    k := k + 1;");
L.push("  END_WHILE;");
L.push("  ASSERT_TRUE(d.Started, 'startup');");
L.push("  seq := 0;");
let now = 0;
const emitChecks = (tt: number) => {
  const c = checks.find((x) => x.t === tt);
  if (!c) return;
  for (const [name, expr, v, how] of c.vals) {
    const msg = `t=${tt} ${name}`;
    if (how === "eq") L.push(`  ASSERT_EQ(${expr}, ${v}, '${msg}');`);
    else if (how === "bit0") L.push(`  ASSERT_EQ(${expr} AND 16#0001, ${v}, '${msg}');`);
    else L.push(`  ASSERT_NEAR(${expr}, ${real(v)}, ${real(how)}, '${msg}');`);
  }
};
emitChecks(0);
const times = [...new Set([...checks.map((c) => c.t), ...events.map((e) => e.t)])].sort((a, b) => a - b);
for (const tt of times) {
  if (tt === 0) continue;
  L.push(`  FOR k := 1 TO ${tt - now} DO`);
  L.push("    d(dt := 1.0);");
  L.push("  END_FOR;");
  now = tt;
  emitChecks(tt); // 出来事を入れる前の値
  // 出来事（JS ではこの時刻のステップの後に入れた）
  for (const e of events.filter((x) => x.t === tt)) {
    if (e.kind === "heat") L.push(`  d.Heat := ${e.on ? "TRUE" : "FALSE"};  (* 次のスキャンから効く *)`);
    else if (e.kind === "fault") L.push(`  d.LtFault := ${e.on ? "TRUE" : "FALSE"};`);
    else if (e.kind === "stuck") L.push(`  d.ValveStuck := ${e.on ? "TRUE" : "FALSE"};`);
    else {
      L.push("  seq := seq + 1;");
      L.push(`  d(dt := 0.0, BoxSeq := seq, BoxTag := ${PORT[e.tag]}, BoxItem := ${e.item}, BoxValue := ${real(e.value)}, BoxWriter := 1);`);
      L.push("  d(dt := 0.0);");
      L.push(`  ASSERT_EQ(d.BoxAck, seq, 't=${tt} ${e.tag} item ${e.item} ack');`);
      L.push(`  ASSERT_EQ(d.BoxResult, ${e.result}, 't=${tt} ${e.tag} item ${e.item} result');`);
    }
  }
}
L.push("END_TEST");
writeFileSync(`${here}test_tank.st`, L.join("\n") + "\n");
console.log(`test_tank.st：${t} s、比べる時刻 ${checks.length}、出来事 ${events.length}（トリップ ${tripAt} s、リセット ${resetAt} s）`);
