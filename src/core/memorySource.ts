import type { AttrRef, AttrValue, DataSource, SourceStatus, Writer, WriteResult } from "./types";

/**
 * メモリ上に値を持つデータ源の土台。シミュレーターがこれを継承する。
 * 通信断（disconnected）にすると、全購読者に stale=true の値を送る（DS-1）。
 */
export abstract class MemorySource implements DataSource {
  protected values = new Map<string, AttrValue>();
  private subs = new Map<string, Set<(v: AttrValue) => void>>();
  private statusSubs = new Set<(s: SourceStatus) => void>();
  private _status: SourceStatus = "connected";

  get status(): SourceStatus {
    return this._status;
  }

  protected key(ref: AttrRef): string {
    return `${ref.instance}.${ref.attribute}`;
  }

  subscribe(ref: AttrRef, onValue: (v: AttrValue) => void): () => void {
    const k = this.key(ref);
    if (!this.subs.has(k)) this.subs.set(k, new Set());
    this.subs.get(k)!.add(onValue);
    const cur = this.values.get(k);
    if (cur) onValue(this._status === "connected" ? cur : { ...cur, stale: true });
    return () => this.subs.get(k)?.delete(onValue);
  }

  onStatus(cb: (s: SourceStatus) => void): () => void {
    this.statusSubs.add(cb);
    return () => this.statusSubs.delete(cb);
  }

  /** データ源側で値を更新する（PLC から値が届いた、に相当） */
  protected publish(instance: string, attribute: string, value: unknown, now: number): void {
    const k = `${instance}.${attribute}`;
    const prev = this.values.get(k);
    if (prev && JSON.stringify(prev.value) === JSON.stringify(value)) return; // 変化があったときだけ通知
    const v: AttrValue = { value, timestamp: now, stale: false };
    this.values.set(k, v);
    if (this._status !== "connected") return;
    this.subs.get(k)?.forEach((cb) => cb(v));
  }

  read(instance: string, attribute: string): unknown {
    return this.values.get(`${instance}.${attribute}`)?.value;
  }

  setStatus(s: SourceStatus): void {
    this._status = s;
    for (const [k, set] of this.subs) {
      const cur = this.values.get(k);
      if (cur) set.forEach((cb) => cb(s === "connected" ? cur : { ...cur, stale: true }));
    }
    this.statusSubs.forEach((cb) => cb(s));
  }

  abstract write(ref: AttrRef, value: unknown, as: Writer): Promise<WriteResult>;
}
