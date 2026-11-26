import { describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteStore } from "../src/node/sqliteStore";
import { BACKUP_MANIFEST, checkManifest, loadProject, projectFiles, projectVersion, sha256 } from "../src/node/project";
import { readFileSync } from "node:fs";

/** Node-RED 側の部品：SQLite の記録とプロジェクトフォルダー（HMI 07 の 1・2 章） */
const tmp = () => mkdtempSync(join(tmpdir(), "picot-test-"));
const PROJECT = resolve(__dirname, "../projects/tank");

describe("SqliteStore", () => {
  it("事象・トレンド・最後の値を書いて読める。閉じて開き直しても残る", () => {
    const path = join(tmp(), "records/tank.db");
    let s = new SqliteStore(path, "abc123");
    s.addEvent({ ts: 1000, kind: "change", tag: "LIC-101", attr: "pb", from: 120, to: 150, by: "engineer", text: "PB 120 → 150" });
    s.addEvent({ ts: 2000, kind: "alarm", tag: "LT-101", attr: "H", to: "発生", by: "plc", priority: 3, text: "H 発生" });
    s.addTrend([{ ts: 1000, tag: "LT-101", attr: "pv", value: 49.5 }, { ts: 11000, tag: "LT-101", attr: "pv", value: 50.1 }]);
    s.setLastValues(new Map([["LIC-101.pb", 150]]), 1000);
    s.setLastValues(new Map([["LIC-101.pb", 160]]), 3000);
    s.close();
    s = new SqliteStore(path, "def456");
    expect(s.events({}).map((e) => e.kind)).toEqual(["alarm", "change"]);
    expect(s.events({ kind: "change", tag: "LIC-101" })[0]).toMatchObject({ from: 120, to: 150, by: "engineer", version: "abc123" });
    expect(s.trend("LT-101", "pv", 5000).map((p) => p.value)).toEqual([50.1]);
    expect(s.lastValues().get("LIC-101.pb")).toBe(160);
    s.close();
  });
});

describe("プロジェクトフォルダー", () => {
  it("picot-project.json から画面定義・対応表・記録とパラメーターの置き場所が分かる", () => {
    const p = loadProject(PROJECT);
    expect(p.file.connections.map((c) => [c.name, c.mode])).toEqual([["tank", "standard"], ["legacy", "proxy"]]);
    expect(p.screen.instances.length).toBeGreaterThan(5);
    expect(p.paramsPath("tank")).toBe(join(PROJECT, "params/parameters.json"));
    expect(p.paramsPath("legacy")).toBe(join(PROJECT, "params/parameters-legacy.json"));
    expect(p.recordPath("legacy")).toBe(join(PROJECT, "records/legacy.db"));
    expect(() => p.connection("x")).toThrow(/接続 x/);
  });

  it("バックアップに入れるファイル：records・backups は入れない（--with-records のときだけ records を入れる）。SQLite の作業中のファイルは入れない", () => {
    const d = tmp();
    cpSync(join(PROJECT, "picot-project.json"), join(d, "picot-project.json"));
    for (const f of ["screens/a.json", "records/tank.db", "records/tank.db-wal", "backups/x.zip", "plc/tank/program.zip"]) {
      const p = join(d, f);
      cpSync(join(PROJECT, "picot-project.json"), p, { force: true });
    }
    expect(projectFiles(d)).toEqual(["picot-project.json", "plc/tank/program.zip", "screens/a.json"]);
    expect(projectFiles(d, { withRecords: true })).toEqual(["picot-project.json", "plc/tank/program.zip", "records/tank.db", "screens/a.json"]);
  });

  it("版：Git でないフォルダーは中身のハッシュ。目録があれば目録の版、中身が違えば +changed", () => {
    const d = tmp();
    writeFileSync(join(d, "picot-project.json"), "{}");
    const v = projectVersion(d);
    expect(v).toMatch(/^sha-[0-9a-f]{10}$/);
    writeFileSync(join(d, "a.txt"), "1");
    expect(projectVersion(d)).not.toBe(v);
    const v2 = projectVersion(d);
    cpSync(join(d, "a.txt"), join(d, "params/parameters.json"));
    expect(projectVersion(d)).toBe(v2); // パラメーターセーブでは版は変わらない
    const files = projectFiles(d).map((path) => {
      const b = readFileSync(join(d, path));
      return { path, size: b.length, sha256: sha256(b) };
    });
    const m = { format: "picot-hmi-backup" as const, formatVersion: 1 as const, project: "t", version: "a1b2c3d", createdAt: "", withParams: false, withRecords: false, files };
    writeFileSync(join(d, BACKUP_MANIFEST), JSON.stringify(m));
    expect(projectVersion(d)).toBe("a1b2c3d");
    expect(checkManifest(d, m)).toEqual({ missing: [], changed: [] });
    writeFileSync(join(d, "a.txt"), "2");
    expect(checkManifest(d, m).changed).toEqual(["a.txt"]);
    expect(projectVersion(d)).toBe("a1b2c3d+changed");
  });
});
