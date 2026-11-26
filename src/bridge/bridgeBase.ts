import { PROTOCOL_VERSION, parseClientMessage, type ServerMessage, type WireValue } from "../core/protocol";
import type { AttrRef, SourceStatus, Writer, WriteResult } from "../core/types";
import { BY_LABEL, HIST_INTERVAL_S, type BlockRecords, type PlantView, type WritePlan } from "./plantView";
import type { RecordStore } from "./recordStore";

/**
 * Node-RED の中で PLC（Modbus）と画面（WebSocket）をつなぐ部品の土台（HMI 06 の 11.3・12 章）。
 * 標準（PlcBridge：Blocks の PLC・受付箱）と代行（ProxyBridge：既存の PLC・直接書く）が共通で使う。
 * Node-RED の部品には頼らない（Modbus の読み書きの中身を組み立てて返すだけ）ので、試験で確かめられる。
 *
 * Node-RED のフローの役：
 *   - 周期ごとに readRanges() を Modbus（FC3）で読み、onRead() に渡し、最後に poll() を呼ぶ
 *   - 1 秒ごとに tick() を呼ぶ（通信の状態・書き込みの返事の時間切れ）
 *   - 画面から来た文字列を onClient() に渡す
 *   - 返ってきた Out の toClient を画面に、writes を Modbus（FC16）に、書かれた順に送る
 */

/** Modbus の書き込み 1 回（FC16：address から values を続けて書く） */
export interface ModbusWrite {
  address: number;
  values: number[];
}

/** 画面へのメッセージ。session があればその画面だけ、無ければ全部の画面へ */
export interface ToClient {
  session?: string;
  msg: ServerMessage;
}

export interface Out {
  toClient: ToClient[];
  writes: ModbusWrite[];
}

export interface BridgeOptions {
  /** 時計（試験用） */
  now?: () => Date;
  /** 読めない（標準は生存カウンターが止まったままも）この時間で通信断（ms） */
  aliveTimeoutMs?: number;
  /** 書き込みの返事を待つ時間（ms） */
  replyTimeoutMs?: number;
  /** 記録の受け口（HMI 07 の 1 章）。無ければ記録しない */
  store?: RecordStore;
  /** 記録に書く接続の名前（例："tank"） */
  name?: string;
}
/** 旧名（手順 4） */
export type PlcBridgeOptions = BridgeOptions;

export type WordType = "INT" | "WORD" | "REAL" | "DINT";
export type WordOrder = "high_word_first" | "low_word_first";

/** 1 回の読み込みのワード数の上限（Modbus の FC3） */
const MAX_READ = 125;

/** 待っている書き込み 1 件。plan は順番が来たときに作る（そのときの値で検査する） */
export interface Job {
  session?: string;
  /** 画面の書き込みの番号（デモの筋書きの要求は無し） */
  id?: number;
  /** 記録に残す操作（画面からの書き込み） */
  op?: { ref: AttrRef; value: unknown; as: Writer };
  make: () => WritePlan;
}

/** PLC に送った 1 件。check は読むたびに呼び、結果の番号がそろえば返す（まだなら null） */
export interface Sent {
  writes: ModbusWrite[];
  check: () => number | null;
  /** 時間切れのときの理由 */
  timeoutReason: string;
}
interface Inflight extends Job {
  sentAt: number;
  sent: Sent;
  finish: (n: number) => WriteResult;
}

export abstract class BridgeBase {
  private regs = new Map<number, number>();
  private last = new Map<string, string>();
  protected status: SourceStatus = "connecting";
  protected lastReadOk = -Infinity;
  private queue: Job[] = [];
  private inflight: Inflight | null = null;
  private lastSample = -Infinity;
  /** 通信断になってから、まだつながっていない */
  private lost = false;
  /** 読み込みを止めている（デモの「通信断」） */
  paused = false;
  protected readonly o: Required<Omit<BridgeOptions, "store" | "name">>;
  readonly store: RecordStore | null;

  constructor(
    readonly view: PlantView,
    protected wordOrder: WordOrder,
    opts: BridgeOptions = {},
  ) {
    this.o = { now: opts.now ?? (() => new Date()), aliveTimeoutMs: opts.aliveTimeoutMs ?? 3000, replyTimeoutMs: opts.replyTimeoutMs ?? 2000 };
    this.store = opts.store ?? null;
    if (this.store) {
      const now = this.o.now();
      view.attachStore(this.store, now);
      this.store.addEvent({ ts: now.getTime(), kind: "system", tag: "$system", to: "起動", text: `Node-RED 起動（${opts.name ?? "PLC"}、プロジェクトの版 ${this.store.version}）` });
    }
  }

  /** 記録を閉じる（Node-RED のフローを止めるとき） */
  close(): void {
    this.store?.close();
  }

  // ---------- 種類ごとに決めること ----------

  /** 読む番地（ワード） */
  protected abstract readWords(): number[];
  /** 読んだ値からブロックの出力の記録を作る（代行はここで Blocks の JS を動かす） */
  protected abstract records(now: Date): BlockRecords;
  /** 読むたびの前処理（標準：生存カウンター・受付箱の番号の始まり） */
  protected onPoll(_t: number): void {}
  /** 通信が正常か（読めていることに加えて。標準：生存カウンターが動いている） */
  protected healthy(_t: number): boolean {
    return true;
  }
  /** 書き込みを送れる状態か（標準：受付箱の番号が決まった） */
  protected canSend(): boolean {
    return true;
  }
  /** PLC への要求を Modbus の書き込みにする。送れないなら理由の文 */
  protected abstract send(req: Extract<WritePlan, { kind: "request" }>["req"]): Sent | string;
  /** 書ける属性の一覧（"タグ.属性"）。undefined は制限なし */
  protected writable(): string[] | undefined {
    return undefined;
  }
  /** 画面の書き込みを、許可リストなどで先に断る（代行：LG-4）。断らないなら null */
  protected precheck(_ref: AttrRef): string | null {
    return null;
  }
  /** デモの筋書き */
  protected abstract demo(out: Out, act: string, value: unknown): void;

  // ---------- 読む ----------

  /** 読む範囲（読む番地を、125 ワード以内のかたまりにまとめる） */
  readRanges(): { address: number; quantity: number }[] {
    if (this.paused) return [];
    const sorted = [...new Set(this.readWords())].sort((a, b) => a - b);
    const out: { address: number; quantity: number }[] = [];
    for (const w of sorted) {
      const cur = out[out.length - 1];
      if (cur && w < cur.address + MAX_READ) cur.quantity = w - cur.address + 1;
      else out.push({ address: w, quantity: 1 });
    }
    return out;
  }

  /** 読めたワードを受け取る */
  onRead(address: number, words: number[]): void {
    words.forEach((w, k) => this.regs.set(address + k, w & 0xffff));
  }

  /** 読めなかったとき（Modbus のエラー）。すぐには通信断にせず、時間切れ（tick）で判断する */
  onReadError(): void {
    /* 何もしない：最後に読めた時刻から aliveTimeoutMs で通信断になる */
  }

  protected word(a: number): number {
    return this.regs.get(a) ?? 0;
  }

  /** 番地の値を型どおりに読む。REAL は 32 bit なので有効数字 7 桁に丸める（0.1 が 0.10000000149… と出ないように） */
  protected decode(type: WordType, address: number): number {
    const a = this.word(address);
    if (type === "WORD") return a;
    if (type === "INT") return a >= 0x8000 ? a - 0x10000 : a;
    const b = this.word(address + 1);
    const [hi, lo] = this.wordOrder === "low_word_first" ? [b, a] : [a, b];
    const buf = new DataView(new ArrayBuffer(4));
    buf.setUint16(0, hi);
    buf.setUint16(2, lo);
    return type === "REAL" ? Number(buf.getFloat32(0).toPrecision(7)) : buf.getInt32(0);
  }

  protected encode(type: WordType, v: number): number[] {
    if (type === "INT" || type === "WORD") return [Math.trunc(v) & 0xffff];
    const buf = new DataView(new ArrayBuffer(4));
    if (type === "REAL") buf.setFloat32(0, v);
    else buf.setInt32(0, Math.trunc(v));
    const hi = buf.getUint16(0), lo = buf.getUint16(2);
    return this.wordOrder === "low_word_first" ? [lo, hi] : [hi, lo];
  }

  /** 1 回分を読み終えたら呼ぶ。画面へ変わった値を送り、書き込みの返事を見る */
  poll(): Out {
    const out: Out = { toClient: [], writes: [] };
    const now = this.o.now();
    const t = now.getTime();
    this.lastReadOk = t;
    this.onPoll(t);
    // 通信断のあとに読めた値は、前の値と突き合わせて「画面以外（通信断の間）」とする（ST-4）
    if (this.lost) this.view.resync("通信断の間");
    this.view.update(this.records(now), now);
    if (t - this.lastSample >= HIST_INTERVAL_S * 1000) {
      this.lastSample = t;
      this.view.sampleHistory();
    }
    this.checkReply(out, t);
    this.refreshStatus(out, t);
    this.pushChanged(out, t);
    this.next(out, t);
    return out;
  }

  /** 1 秒ごとに呼ぶ（読めなくなったときの通信断、返事の時間切れ） */
  tick(): Out {
    const out: Out = { toClient: [], writes: [] };
    const t = this.o.now().getTime();
    this.checkReply(out, t);
    this.refreshStatus(out, t);
    this.next(out, t);
    return out;
  }

  protected refreshStatus(out: Out, t: number): void {
    const ok = !this.paused && t - this.lastReadOk < this.o.aliveTimeoutMs && this.healthy(t);
    const s: SourceStatus = ok ? "connected" : this.lastReadOk < 0 && !this.paused ? "connecting" : "disconnected";
    if (s === this.status) return;
    this.status = s;
    out.toClient.push({ msg: { t: "status", status: s } });
    if (s === "connected") {
      this.view.record({ ts: t, kind: "comm", tag: "$system", to: "接続", text: this.lost ? "PLC との通信が戻りました" : "PLC とつながりました" });
      this.lost = false;
    } else if (s === "disconnected") {
      this.lost = true;
      this.view.record({ ts: t, kind: "comm", tag: "$system", to: "通信断", text: this.paused ? "PLC との通信断（デモ）" : "PLC との通信断" });
    }
    // 通信断になったら、待っている書き込みは断る（PLC が採用したかは分からない）
    if (s !== "connected") {
      if (this.inflight) this.reply(out, this.inflight, { ok: false, reason: "PLC との通信が切れました。値が変わったかを確かめてください" });
      this.inflight = null;
      for (const j of this.queue) this.reply(out, j, { ok: false, reason: "通信断のため操作できません" });
      this.queue = [];
    }
  }

  private pushChanged(out: Out, t: number): void {
    const values: WireValue[] = [];
    for (const [i, a, v] of this.view.attributes()) {
      const k = `${i}.${a}`;
      const s = JSON.stringify(v);
      if (this.last.get(k) === s) continue;
      this.last.set(k, s);
      values.push({ i, a, v, ts: t });
    }
    if (values.length) out.toClient.push({ msg: { t: "update", values } });
  }

  /** つないだ画面に全部の値と通信の状態を送る */
  private snapshot(session?: string): ToClient[] {
    const t = this.o.now().getTime();
    const values = this.lastReadOk < 0 ? [] : this.view.attributes().map(([i, a, v]) => ({ i, a, v, ts: t }));
    const writable = this.writable();
    return [
      { session, msg: { t: "snapshot", v: PROTOCOL_VERSION, values, ...(writable ? { writable } : {}) } },
      { session, msg: { t: "status", status: this.status } },
    ];
  }

  // ---------- 画面から ----------

  /** 画面から来た文字列。session は Node-RED の WebSocket の _session.id */
  onClient(text: string, session?: string): Out {
    const out: Out = { toClient: [], writes: [] };
    const m = parseClientMessage(text);
    if (!m) return out;
    if (m.t === "hello") out.toClient.push(...this.snapshot(session));
    else if (m.t === "write") this.write(out, { instance: m.ref.instance, attribute: m.ref.attribute }, m.value, m.as, session, m.id);
    else if (m.t === "demo") this.demo(out, m.act, m.value);
    this.next(out, this.o.now().getTime());
    return out;
  }

  /** 画面を通さない書き込み（デモの筋書き、試験） */
  request(ref: AttrRef, value: unknown, as: Writer): Out {
    const out: Out = { toClient: [], writes: [] };
    this.write(out, ref, value, as);
    this.next(out, this.o.now().getTime());
    return out;
  }

  private write(out: Out, ref: AttrRef, value: unknown, as: Writer, session?: string, id?: number): void {
    const why = this.precheck(ref);
    const op = id === undefined ? undefined : { ref, value, as };
    if (why) return this.reply(out, { session, id, op, make: () => ({ kind: "done", result: { ok: false, reason: why } }) }, { ok: false, reason: why });
    this.enqueue(out, { session, id, op, make: () => this.view.planWrite(ref, value, as) });
  }

  protected enqueue(out: Out, j: Job): void {
    if (this.status !== "connected") return this.reply(out, j, { ok: false, reason: "通信断のため操作できません" });
    this.queue.push(j);
  }

  private reply(out: Out, j: Job, r: WriteResult): void {
    if (j.op) {
      const { ref, value, as } = j.op;
      const what = `${ref.instance}.${ref.attribute} ← ${JSON.stringify(value)}`;
      this.view.record({
        ts: this.o.now().getTime(), kind: "op", tag: ref.instance, attr: ref.attribute, to: value, by: as,
        text: r.ok ? `${what}（${BY_LABEL[as] ?? as}）` : `${what}（${BY_LABEL[as] ?? as}）断った：${r.reason}`,
      });
    }
    if (j.id === undefined) return;
    out.toClient.push({ session: j.session, msg: r.ok ? { t: "writeResult", id: j.id, ok: true } : { t: "writeResult", id: j.id, ok: false, reason: r.reason } });
  }

  /** 書き込みは 1 件ずつ。前の 1 件の返事が来てから次を送る */
  private next(out: Out, t: number): void {
    while (!this.inflight && this.queue.length && this.status === "connected" && this.canSend()) {
      const j = this.queue.shift()!;
      const plan = j.make();
      if (plan.kind === "done") {
        this.reply(out, j, plan.result);
        // PLC に書かない項目（確認・オペレーションマーク）は、すぐに画面へ写す
        this.pushChanged(out, t);
        continue;
      }
      const sent = this.send(plan.req);
      if (typeof sent === "string") {
        this.reply(out, j, { ok: false, reason: sent });
        continue;
      }
      out.writes.push(...sent.writes);
      this.inflight = { ...j, sentAt: t, sent, finish: plan.finish };
    }
  }

  private checkReply(out: Out, t: number): void {
    const f = this.inflight;
    if (!f) return;
    const n = this.lastReadOk >= f.sentAt ? f.sent.check() : null;
    if (n !== null) {
      this.inflight = null;
      this.reply(out, f, f.finish(n));
      this.pushChanged(out, t);
    } else if (t - f.sentAt > this.o.replyTimeoutMs) {
      this.inflight = null;
      this.reply(out, f, { ok: false, reason: f.sent.timeoutReason });
    }
  }
}
