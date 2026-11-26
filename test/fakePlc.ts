import { readFileSync } from "node:fs";
import type { BlockMap, MapRow, ModbusWrite } from "../src/bridge";

/** 標準の番地の表（gen.mjs が作る） */
export const map = JSON.parse(readFileSync(new URL("../projects/tank/node-red/tank-blocks.json", import.meta.url), "utf8")) as BlockMap;

/** 番地の表どおりに、シミュレーターのブロックの出力を保持レジスタに置く偽の PLC */
export class FakePlc {
  regs = new Map<number, number>();
  ack = 0;
  result = 0;
  /* eslint-disable @typescript-eslint/no-explicit-any */
  constructor(readonly sim: any) {}
  private put(r: MapRow, v: number) {
    const dv = new DataView(new ArrayBuffer(4));
    if (r.type === "REAL") dv.setFloat32(0, v);
    else if (r.type === "DINT") dv.setInt32(0, v);
    else {
      this.regs.set(r.modbus, v & 0xffff);
      return;
    }
    this.regs.set(r.modbus, dv.getUint16(0));
    this.regs.set(r.modbus + 1, dv.getUint16(2));
  }
  private get(r: MapRow): number {
    const a = this.regs.get(r.modbus) ?? 0;
    if (r.type === "INT") return a >= 0x8000 ? a - 0x10000 : a;
    if (r.type === "WORD") return a;
    const dv = new DataView(new ArrayBuffer(4));
    dv.setUint16(0, a);
    dv.setUint16(2, this.regs.get(r.modbus + 1) ?? 0);
    return r.type === "REAL" ? dv.getFloat32(0) : dv.getInt32(0);
  }
  private row(field: string) {
    return map.rows.find((r) => r.tag === "$system" && r.field === field)!;
  }
  sync() {
    const rec = this.sim.records();
    const sys: Record<string, number> = { Alive: this.sim.disp.Alive, BoxSTS: 0, BoxDIAG: 0, BoxAck: this.ack, BoxResult: this.result };
    for (const r of map.rows) if (r.dir === "read") this.put(r, r.tag === "$system" ? sys[r.field] : rec[r.tag][r.field]);
  }
  read(address: number, quantity: number) {
    return Array.from({ length: quantity }, (_, k) => this.regs.get(address + k) ?? 0);
  }
  write(w: ModbusWrite) {
    w.values.forEach((v, k) => this.regs.set(w.address + k, v));
    const seqRow = this.row("BoxSeq");
    if (seqRow.modbus < w.address || seqRow.modbus >= w.address + w.values.length) return;
    // Seq が書かれたら受付箱が 1 件受け取る（値は先に書かれているはず）
    const n = this.get(this.row("BoxTag"));
    const tag = map.rows.find((r) => r.n === n)!.tag;
    this.result = this.sim.request(tag, this.get(this.row("BoxItem")), this.get(this.row("BoxValue")), this.get(this.row("BoxWriter")));
    this.ack = this.get(seqRow);
  }
}
