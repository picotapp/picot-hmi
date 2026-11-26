import { MemorySource } from "./memorySource";
import { PROTOCOL_VERSION, parseServerMessage, type ClientMessage } from "./protocol";
import type { AttrRef, SourceStatus, Writer, WriteResult } from "./types";

/** ブラウザの WebSocket のうち、使う部分だけ（テストで差し替えられるように） */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface WebSocketSourceOptions {
  /** WebSocket を作る関数（既定はブラウザの WebSocket） */
  connect?: (url: string) => SocketLike;
  /** 切れたあと、つなぎ直すまでの時間（ms） */
  reconnectMs?: number;
  /** 書き込みの返事を待つ時間（ms）。PLC の受付箱の処理を含む */
  writeTimeoutMs?: number;
  /** 時計（テスト用） */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

const OPEN = 1;

/**
 * Node-RED につなぐデータ源（DS-3）。画面の部品から見るとシミュレーターと同じ受け口。
 *
 * 状態（status）は 2 つの通信の両方を見る：
 *   画面 ⇄ Node-RED（WebSocket）と、Node-RED ⇄ PLC（Node-RED が status で知らせる）。
 *   どちらかが切れたら disconnected にして、値を stale にし、操作を止める（DS-1）。
 */
export class WebSocketSource extends MemorySource {
  private ws: SocketLike | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: WriteResult) => void; timer: unknown }>();
  private plcStatus: SourceStatus = "connecting";
  private gotSnapshot = false;
  /** 書ける属性（"タグ.属性"）。null は制限なし（標準モード） */
  private writable: Set<string> | null = null;
  private closed = false;
  private reconnectTimer: unknown = null;
  private readonly o: Required<WebSocketSourceOptions>;

  constructor(
    private url: string,
    opts: WebSocketSourceOptions = {},
  ) {
    super();
    this.o = {
      connect: opts.connect ?? ((u) => new WebSocket(u) as unknown as SocketLike),
      reconnectMs: opts.reconnectMs ?? 2000,
      writeTimeoutMs: opts.writeTimeoutMs ?? 5000,
      setTimer: opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
    };
    this.setStatus("connecting");
    this.open();
  }

  /** つなぐのをやめる（画面を閉じるとき） */
  close(): void {
    this.closed = true;
    if (this.reconnectTimer) this.o.clearTimer(this.reconnectTimer);
    this.ws?.close();
    this.failPending("画面を閉じました");
  }

  private open(): void {
    if (this.closed) return;
    const ws = this.o.connect(this.url);
    this.ws = ws;
    ws.onopen = () => {
      // つながっても、最初の snapshot が来るまでは connecting のまま（古い値で操作させない）
      this.gotSnapshot = false;
      this.send({ t: "hello", v: PROTOCOL_VERSION });
    };
    ws.onmessage = (ev) => this.onMessage(String(ev.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failPending("Node-RED との通信が切れました。結果を確かめてください");
      this.refreshStatus();
      if (!this.closed) this.reconnectTimer = this.o.setTimer(() => this.open(), this.o.reconnectMs);
    };
    ws.onerror = () => {
      /* onclose が続けて呼ばれるので、そちらで扱う */
    };
  }

  private onMessage(text: string): void {
    const m = parseServerMessage(text);
    if (!m) return;
    if (m.t === "snapshot" || m.t === "update") {
      for (const x of m.values) this.publish(x.i, x.a, x.v, x.ts);
      if (m.t === "snapshot") {
        this.writable = Array.isArray(m.writable) ? new Set(m.writable) : null;
        this.gotSnapshot = true;
        this.refreshStatus();
      }
    } else if (m.t === "status") {
      this.plcStatus = m.status;
      this.refreshStatus();
    } else if (m.t === "writeResult") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.o.clearTimer(p.timer);
      this.pending.delete(m.id);
      p.resolve(m.ok ? { ok: true } : { ok: false, reason: m.reason ?? "受け付けられませんでした" });
    }
  }

  private refreshStatus(): void {
    const wsUp = !!this.ws && this.ws.readyState === OPEN && this.gotSnapshot;
    const s: SourceStatus = !wsUp ? (this.ws ? "connecting" : "disconnected") : this.plcStatus;
    if (s !== this.status) this.setStatus(s);
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      this.o.clearTimer(p.timer);
      p.resolve({ ok: false, reason });
      this.pending.delete(id);
    }
  }

  private send(m: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** 書ける属性か（代行モードの許可リスト：LG-4） */
  canWrite(ref: AttrRef): boolean {
    return !this.writable || this.writable.has(`${ref.instance}.${ref.attribute}`);
  }

  /** デモの筋書きを送る（模擬の PLC だけ。通信断の間も送れる）。送れなければ false */
  demo(act: string, value?: unknown): boolean {
    return this.send({ t: "demo", act, value });
  }

  async write(ref: AttrRef, value: unknown, as: Writer): Promise<WriteResult> {
    if (this.status !== "connected" || !this.ws) return { ok: false, reason: "通信断のため操作できません" };
    const id = this.nextId++;
    const msg: ClientMessage = { t: "write", id, ref, value, as };
    return new Promise<WriteResult>((resolve) => {
      const timer = this.o.setTimer(() => {
        this.pending.delete(id);
        // 送った後に返事が無い：PLC が採用したかどうか分からない。画面の値（PLC から読んだ値）で確かめてもらう
        resolve({ ok: false, reason: "応答がありません。値が変わったかを確かめてください" });
      }, this.o.writeTimeoutMs);
      this.pending.set(id, { resolve, timer });
      this.ws!.send(JSON.stringify(msg));
    });
  }
}
