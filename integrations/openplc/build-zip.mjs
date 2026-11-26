#!/usr/bin/env node
/**
 * ST → OpenPLC Runtime v4 の program.zip（エディターを使わずに作る）
 *
 * 使い方：node build-zip.mjs <出力フォルダー> <a.st> [b.st ...]
 *   → <出力フォルダー>/gen/（中身）と <出力フォルダー>/program.zip
 *
 * zip の中身（ランタイム v4.3.2 の scripts/compile.sh・Makefile.strucpp が求めるもの）：
 *   generated.hpp、*.cpp（POU ごと＋configuration.cpp）、generated_debug.cpp（デバッグの表。無いと読み込みで止まる）、
 *   defines.h（PROGRAM_MD5）、strucpp_runtime/include/（STruC++ のランタイムのヘッダー）、conf/*.json（あれば。プラグインの設定）
 * STruC++ は npm 版 0.8.0 の compile() を使う（コマンド版はデバッグの表を出さないため）。
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** STruC++ の道具（リポジトリの外。環境変数 STRUCPP_TOOLS に入れる） */
const TOOLS = process.env.STRUCPP_TOOLS ?? (() => { throw new Error("STRUCPP_TOOLS に STruC++ の道具のフォルダーを入れてください"); })();
const PKG = join(TOOLS, "strucpp-npm-0.8.0/package");
const RUNTIME_INC = join(TOOLS, "strucpp-0.8.0/strucpp/runtime/include");

const [outDir, ...stFiles] = process.argv.slice(2);
if (!outDir || stFiles.length === 0) {
  console.error("使い方：node build-zip.mjs <出力フォルダー> <a.st> [b.st ...]");
  process.exit(2);
}

const { compile } = await import(join(PKG, "dist/index.js"));
const { discoverStlibs } = await import(join(PKG, "dist/node/index.js"));

/*
 * Modbus の番地を固定する（HMI 06 §3・§9、2026-11-25 決定：直し方 1）
 * ランタイム v4.3.2 は保持レジスタを「使った一番大きな番号まで」に縮めて %QW → %MW → %MD の順に詰める。
 * 各領域の最後の番号にダミーを置いて大きさを 1024 個に固定し、番地を v3 と同じ並び
 * （%QW 0〜、%MW 1024〜、%MD 2048〜）にする。ダミーは CONFIGURATION の VAR_GLOBAL に足す。
 */
const AREA_MAX = 1023;
const PAD = `  VAR_GLOBAL
    PicotPadQW AT %QW${AREA_MAX} : INT;
    PicotPadMW AT %MW${AREA_MAX} : INT;
    PicotPadMD AT %MD${AREA_MAX} : DINT;
  END_VAR
`;
let source = stFiles.map((f) => readFileSync(f, "utf8")).join("\n");
for (const m of source.matchAll(/%([QM])([WD])(\d+)/gi)) {
  if (Number(m[3]) > AREA_MAX) {
    console.error(`%${m[1]}${m[2]}${m[3]} は ${AREA_MAX} を超えている（番地が固定できない）`);
    process.exit(1);
  }
}
if (!/PicotPadQW/.test(source)) {
  const cfg = source.match(/^\s*CONFIGURATION\s+\w+\s*$/im);
  if (!cfg) {
    console.error("CONFIGURATION が見つからない（番地を固定するダミーを足せない）");
    process.exit(1);
  }
  const at = cfg.index + cfg[0].length;
  source = source.slice(0, at) + "\n" + PAD + source.slice(at);
}
const md5 = createHash("md5").update(source).digest("hex");
const r = compile(source, { debug: true, libraries: discoverStlibs(join(PKG, "libs")), md5 });
if (!r.success) {
  for (const e of r.errors) console.error(`${e.file ?? ""}:${e.line}:${e.column} ${e.message}`);
  process.exit(1);
}

const gen = resolve(outDir, "gen");
rmSync(gen, { recursive: true, force: true });
mkdirSync(gen, { recursive: true });
writeFileSync(join(gen, "generated.hpp"), r.headerCode);
for (const f of r.cppFiles) writeFileSync(join(gen, f.name), f.content);
if (r.libraryHeader) writeFileSync(join(gen, r.libraryHeader.name), r.libraryHeader.content);
if (!r.debugTableCpp) throw new Error("デバッグの表（debugTableCpp）が出なかった");
writeFileSync(join(gen, "generated_debug.cpp"), r.debugTableCpp);
writeFileSync(join(gen, "defines.h"), `#pragma once\n#define PROGRAM_MD5 "${md5}"\n`);
cpSync(RUNTIME_INC, join(gen, "strucpp_runtime/include"), { recursive: true });
const conf = resolve(outDir, "conf");
if (existsSync(conf)) cpSync(conf, join(gen, "conf"), { recursive: true });

const zip = resolve(outDir, "program.zip");
rmSync(zip, { force: true });
execFileSync("zip", ["-qr", zip, "."], { cwd: gen });
console.log(`${zip}（${r.cppFiles.length} 個の .cpp、md5 ${md5}）`);
for (const w of r.warnings) console.warn(`警告 ${w.line}:${w.column} ${w.message}`);
