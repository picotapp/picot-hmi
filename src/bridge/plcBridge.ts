import type { ScreenDef } from "../core/types";
import { BridgeBase, type BridgeOptions, type Out, type Sent, type WordOrder } from "./bridgeBase";
import { PlantView, type BlockRecords, type BoxRequest } from "./plantView";

/**
 * 標準モード：PICOT Blocks の PLC につなぐ（HMI 06 の 11.3）。
 * 判定は PLC のブロック。書き込みは受付箱（値を先に、Tag〜Seq を 1 回で後に）。生存カウンターで通信を見る。
 */

/** 番地の表の 1 行（projects/tank/node-red/tank-blocks.json） */
export interface MapRow {
  tag: string;
  n: number;
  field: string;
  ref: string;
  /** 保持レジスタの番号（0 始まり） */
  modbus: number;
  type: "INT" | "WORD" | "REAL" | "DINT";
  dir: "read" | "write";
}
export interface BlockMap {
  wordOrder: WordOrder;
  rows: MapRow[];
}

export class PlcBridge extends BridgeBase {
  private readRows: MapRow[];
  private box: Record<string, MapRow> = {};
  private alive: number | null = null;
  private aliveChangedAt = -Infinity;
  private seq: number | null = null;
  private scenario = 0;

  constructor(screen: ScreenDef, map: BlockMap, opts: BridgeOptions = {}) {
    const ports: Record<string, number> = {};
    for (const r of map.rows) if (r.n > 0) ports[r.tag] = r.n;
    super(new PlantView(screen, ports), map.wordOrder, opts);
    this.readRows = map.rows.filter((r) => r.dir === "read");
    for (const r of map.rows) if (r.tag === "$system") this.box[r.field] = r;
    for (const f of ["Alive", "BoxTag", "BoxItem", "BoxWriter", "BoxSeq", "BoxAck", "BoxResult", "BoxValue"]) {
      if (!this.box[f]) throw new Error(`番地の表に $system.${f} が無い`);
    }
    if (this.box.BoxSeq.modbus - this.box.BoxTag.modbus !== 4 || this.box.BoxItem.modbus !== this.box.BoxTag.modbus + 1 || this.box.BoxWriter.modbus !== this.box.BoxTag.modbus + 2) {
      throw new Error("受付箱の Tag・Item・Writer・（予備）・Seq が続いた番地にない（1 回で書けない）");
    }
  }

  protected readWords(): number[] {
    return this.readRows.flatMap((r) => (r.type === "REAL" || r.type === "DINT" ? [r.modbus, r.modbus + 1] : [r.modbus]));
  }

  /** ブロックの出力の記録（番地の表の項目名） */
  records(): BlockRecords {
    const rec: BlockRecords = {};
    for (const r of this.readRows) if (r.tag !== "$system") (rec[r.tag] ??= {})[r.field] = this.decode(r.type, r.modbus);
    return rec;
  }

  private sys(field: string): number {
    const r = this.box[field];
    return this.decode(r.type, r.modbus);
  }

  protected onPoll(t: number): void {
    const alive = this.sys("Alive");
    if (alive !== this.alive) {
      this.alive = alive;
      this.aliveChangedAt = t;
    }
    // 受付箱の番号は、つないだときの返事（Ack）の次から始める
    if (this.seq === null) this.seq = this.sys("BoxAck");
  }

  protected healthy(t: number): boolean {
    return t - this.aliveChangedAt < this.o.aliveTimeoutMs;
  }

  protected canSend(): boolean {
    return this.seq !== null;
  }

  /** 受付箱に 1 件：値を先に、Tag・Item・Writer・予備・Seq を 1 回で後に */
  protected send(q: BoxRequest): Sent {
    // 番号は PLC の今の Ack の次（ほかの書き手が受付箱を使っても番号がぶつからないように。HMI 07 の 4 章で見つけた）
    const base = Math.max(this.sys("BoxAck"), 0);
    const seq = (this.seq = base >= 32767 ? 1 : base + 1);
    return {
      writes: [
        { address: this.box.BoxValue.modbus, values: this.encode("REAL", q.value) },
        { address: this.box.BoxTag.modbus, values: [q.port, q.item, q.writer, 0, seq] },
      ],
      check: () => (this.sys("BoxAck") === seq ? this.sys("BoxResult") : null),
      timeoutReason: "PLC が応答しません。値が変わったかを確かめてください",
    };
  }

  // ---------- デモの筋書き（模擬の PLC だけ） ----------

  protected demo(out: Out, act: string, value: unknown): void {
    const bit = (b: number, on: boolean) => {
      this.scenario = on ? this.scenario | b : this.scenario & ~b;
      const r = this.box.Scenario;
      if (r) out.writes.push({ address: r.modbus, values: [this.scenario] });
    };
    if (act === "heat") bit(1, true);
    else if (act === "cool") bit(1, false);
    else if (act === "fault") bit(2, true);
    else if (act === "repair") bit(2, false);
    else if (act === "speed" && this.box.Speed) out.writes.push({ address: this.box.Speed.modbus, values: [Math.max(1, Math.min(10, Math.round(Number(value) || 1)))] });
    else if (act === "high") {
      // 払い出し弁を手動で絞り、液面を上げる（シミュレーターの provokeHighLevel と同じ）
      this.enqueue(out, { make: () => this.view.planWrite({ instance: "LIC-101", attribute: "mode" }, "MAN", "operator") });
      this.enqueue(out, { make: () => this.view.planWrite({ instance: "LIC-101", attribute: "mv" }, 5, "operator") });
    } else if (act === "comm") {
      this.paused = !this.paused;
      if (!this.paused) this.lastReadOk = -Infinity;
      this.refreshStatus(out, this.o.now().getTime());
    }
  }
}
