import { LitElement, css, html, svg, nothing } from "lit";
import type { AlarmEntry, ChangeEntry, DataSource, InstanceDef, InterlockDef, InterlockState, Prediction, ScreenDef, Writer } from "../core/types";
import { formatValue, typo, type Settings } from "../core/settings";
import { TemplateRegistry } from "../core/templates";
import { checkParam, tuningParams, withLiveLimits } from "../core/paramRules";
import { alarmMark, limitMarksV, polyline, stateText, worstAlarm, type DrawCtx } from "./symbols";

/**
 * 操作の要求。ダブルクリックでポップアップを開き、OK で実行する（画面作成基準 OP-3）。
 * input があるときはポップアップで値を入力させる。
 */
interface Pending {
  label: string;
  attr: string;
  value?: unknown;
  tag?: string;
  input?: { type: "number" | "text"; initial: string; unit?: string; hint?: string };
  /** 1回の変更幅：warn を超えたら警告（実行は可）。max は任意で、設定したときだけ超えたら実行できない */
  limits?: { warn: number; max?: number };
  /** 入力できる範囲 */
  range?: [number, number];
  /** 操作前の予測を出す（データ源が predict を持つときだけ） */
  predict?: boolean;
  /** 調整タブの項目：入力規制だけ（警告は出さない）。理由を返せば止める */
  rule?: (v: number) => string | null;
}

type Check = { level: "ok" | "warn" | "block"; text: string };

/**
 * <picot-faceplate>：機器のフェースプレート（画面作成基準 G-4、G-5、G-6、OP-1〜OP-5）。
 * 操作は確認の一手間を挟んでからデータ源に「要求」として書く。表示は常にデータ源が返した状態（H-4）。
 * 設計寸法（設定値 screen.faceplate）で描き、表示幅に合わせて拡大縮小する。
 */
export class PicotFaceplate extends LitElement {
  static properties = {
    instance: { attribute: false },
    definition: { attribute: false },
    settings: { attribute: false },
    colors: { attribute: false },
    source: { attribute: false },
    role: { attribute: false },
    stale: { attribute: false },
    values: { attribute: false },
    interlocks: { attribute: false },
    templateKind: { attribute: false },
    isPump: { attribute: false },
    registry: { attribute: false },
    tab: { state: true },
    pending: { state: true },
    popupValue: { state: true },
    prediction: { state: true },
    message: { state: true },
    scale: { state: true },
  };

  instance!: InstanceDef;
  definition!: ScreenDef;
  settings!: Settings;
  colors!: Record<string, string>;
  source!: DataSource;
  role: Writer = "operator";
  stale = false;
  values!: (attr: string, tag?: string) => unknown;
  interlocks: { def: InterlockDef; state?: InterlockState }[] = [];
  templateKind: "pid" | "device" | "none" = "none";
  isPump = false;
  registry: TemplateRegistry = new TemplateRegistry();
  /** 運転タブ／調整タブ（調整タブはエンジニアモードのときだけ。OP-8） */
  tab: "run" | "tune" = "run";
  pending: Pending | null = null;
  popupValue = "";
  prediction: Prediction | null = null;
  private predictTimer = 0;
  message: { ok: boolean; text: string } | null = null;
  scale = 1;

  private ro?: ResizeObserver;

  static styles = css`
    :host { display: block; }
    .fp { position: absolute; left: 0; top: 0; transform-origin: 0 0; box-sizing: border-box;
      font-family: "Noto Sans JP", "Noto Sans CJK JP", "Hiragino Sans", sans-serif; box-shadow: 6px 6px 0 #00000022;
      /* 置かれたページの行間・文字サイズを受け継がない（高さが決まった枠に収めるため） */
      font-size: 14px; line-height: 1.35; display: flex; flex-direction: column; overflow: hidden; }
    header { display: flex; align-items: baseline; gap: 16px; padding: 14px 18px; }
    header h2 { margin: 0; font-size: 22px; }
    header .desc { font-size: 15px; flex: 1; }
    header button { font-size: 22px; background: none; border: 0; cursor: pointer; padding: 0 4px; }
    .body { padding: 10px 18px; flex: 1; min-height: 0; overflow-y: auto; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    button.op { font: inherit; font-size: 15px; font-weight: 700; min-width: 74px; height: 32px; border-radius: 3px; cursor: pointer; }
    button.op:disabled { cursor: not-allowed; }
    .chip { display: inline-flex; flex-direction: column; font-size: 12px; }
    .chip b { display: inline-block; min-width: 62px; text-align: center; border-radius: 3px; padding: 1px 4px; font-size: 13px; margin-top: 2px; }
    /* 文字の段階（G-8）。大きさは設定値 typography から --t-* で渡す */
    .num { font-family: var(--t-mono); font-weight: 600; font-size: var(--t-vs); text-align: right; display: inline-block; width: 86px; font-variant-numeric: tabular-nums; }
    .num.pv { font-size: var(--t-v); }
    .unit { font-size: var(--t-u); }
    label { font-size: var(--t-u); display: inline-block; width: 64px; }
    input { font: inherit; font-family: monospace; font-size: 16px; width: 100px; height: 28px; text-align: right; box-sizing: border-box; }
    .note { font-size: var(--t-c); margin: 4px 0 0; }
    .overlay { position: absolute; inset: 0; background: #0000002e; display: grid; place-items: center; }
    .popup { width: 400px; max-height: 92%; overflow-y: auto; padding: 16px 18px; border-radius: 6px; box-shadow: 0 8px 24px #00000040; }
    .ptitle { font-size: 16px; font-weight: 700; }
    .msg { font-size: 13px; margin-top: 8px; min-height: 18px; }
    .il { border: 1px solid; padding: 10px 14px; margin-top: 12px; }
    .il.active { border-width: 2.5px; }
    .il h3 { margin: 0 0 4px; font-size: 16px; }
    .il dt { font-size: 13px; font-weight: 700; margin-top: 8px; }
    .il dd { margin: 2px 0 0; font-size: 14px; }
    .first { display: inline-block; font-size: 12px; font-weight: 700; padding: 0 6px; border-radius: 3px; margin-right: 6px; }
    .inhibit { outline: 2px dashed; outline-offset: 4px; }
    .grid { display: grid; grid-template-columns: 180px 1fr; gap: 12px; }
    .tabs { display: flex; align-items: flex-end; gap: 4px; padding: 6px 18px 0; }
    .tabs button { font: inherit; font-size: 14px; padding: 4px 18px; border-radius: 4px 4px 0 0; cursor: pointer; margin-bottom: -1.5px; }
    table.tune { border-collapse: collapse; width: 100%; font-size: 14px; }
    table.tune td { padding: 5px 4px; border-bottom: 1px solid #0000001a; }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.ro = new ResizeObserver(() => {
      const w = this.getBoundingClientRect().width;
      if (w > 0) this.scale = w / this.settings.screen.faceplate.width;
    });
    this.ro.observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ro?.disconnect();
  }

  private v<T>(attr: string, tag = this.instance.tag): T | undefined {
    return this.values(attr, tag) as T | undefined;
  }

  private focusPopup = false;

  private ask(p: Pending): void {
    this.pending = p;
    this.message = null;
    this.focusPopup = true;
    this.popupValue = p.input?.initial ?? "";
    this.prediction = null;
    if (p.predict) this.schedulePredict();
  }

  /** 入力が止まってから予測する（打つたびに模擬しない） */
  private schedulePredict(): void {
    clearTimeout(this.predictTimer);
    const p = this.pending;
    if (!p?.predict || !this.source.predict) return;
    this.predictTimer = window.setTimeout(async () => {
      const v = Number(this.popupValue);
      if (!Number.isFinite(v) || this.check(p).level === "block") return void (this.prediction = null);
      this.prediction = await this.source.predict!({ instance: p.tag ?? this.instance.tag, attribute: p.attr }, v);
    }, 250);
  }

  /** 入力規制と警告（①：入力規制と警告だけ。理由の入力は求めない） */
  private check(p: Pending): Check {
    if (!p.input || p.input.type !== "number") return { level: "ok", text: "" };
    const v = Number(this.popupValue), from = Number(p.input.initial), u = p.input.unit ?? "";
    if (this.popupValue.trim() === "" || !Number.isFinite(v)) return { level: "block", text: "数値を入力してください" };
    if (p.rule) {
      const r = p.rule(v);
      return r ? { level: "block", text: r } : { level: "ok", text: "" };
    }
    if (p.range && (v < p.range[0] || v > p.range[1])) return { level: "block", text: `${p.range[0]}〜${p.range[1]} ${u} の範囲で入力してください` };
    const d = Math.abs(v - from);
    if (p.limits?.max !== undefined && d > p.limits.max) return { level: "block", text: `1回に変更できる幅（±${p.limits.max} ${u}）を超えています` };
    if (p.limits && d > p.limits.warn) return { level: "warn", text: `変更幅が大きい（±${p.limits.warn} ${u} 超）。内容を確かめてから OK を押してください` };
    return { level: "ok", text: "" };
  }

  private async run(): Promise<void> {
    const p = this.pending;
    if (!p) return;
    let value = p.value;
    let label = p.label;
    if (this.check(p).level === "block") return;
    if (p.input) {
      const raw = this.popupValue.trim();
      if (p.input.type === "number") {
        value = Number(raw);
        if (raw === "" || !Number.isFinite(value)) {
          this.message = { ok: false, text: "数値を入力してください" };
          return;
        }
      } else value = raw;
      label = `${p.label}（${p.input.initial || "なし"} → ${raw || "なし"}${p.input.unit ? ` ${p.input.unit}` : ""}）`;
    }
    this.pending = null;
    const r = await this.source.write({ instance: p.tag ?? this.instance.tag, attribute: p.attr }, value, this.role);
    this.message = r.ok ? { ok: true, text: `${label}：受け付けました` } : { ok: false, text: `${label}：${r.reason}` };
  }

  /**
   * 操作ボタン。ワンクリックでは何も変わらない。ダブルクリック（キーボードは Enter）でポップアップを開く。
   */
  private opBtn(label: string, p: Pending, opts: { on?: boolean; disabled?: boolean; extraStyle?: string; cls?: string; describedBy?: string } = {}) {
    // 書き込みを許可していない属性はボタン自体を出さない（押せないのではなく、無い：LG-4）
    if (this.source.canWrite && !this.source.canWrite({ instance: p.tag ?? this.instance.tag, attribute: p.attr })) return nothing;
    return html`<button class="op ${opts.cls ?? ""}" style="${this.btnStyle(!!opts.on)}${opts.extraStyle ?? ""}" ?disabled=${!!opts.disabled}
      aria-pressed=${opts.on === undefined ? nothing : String(opts.on)} aria-describedby=${opts.describedBy ?? nothing} title="ダブルクリックで操作"
      @click=${() => (this.message = { ok: true, text: "ダブルクリックで操作します" })}
      @dblclick=${() => this.ask(p)}
      @keydown=${(e: KeyboardEvent) => e.key === "Enter" && (e.preventDefault(), this.ask(p))}>${label}</button>`;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  render() {
    const c = this.colors, F = this.settings.screen.faceplate, i = this.instance;
    this.style.height = `${F.height * this.scale}px`;
    const T = typo(this.settings);
    const frame = `width:${F.width}px;height:${F.height}px;transform:scale(${this.scale});background:${c.panel};border:2px solid ${c.equipmentLine};color:${c.text};--t-v:${T.value}px;--t-vs:${T.valueSub}px;--t-n:${T.name}px;--t-u:${T.unit}px;--t-c:${T.caption}px;--t-mono:${T.mono};`;
    const tunable = this.role === "engineer" ? tuningParams(i, this.registry) : [];
    const tab = tunable.length ? this.tab : "run";
    const body = tab === "tune" ? this.renderTuning() : this.templateKind === "pid" ? this.renderPid() : this.templateKind === "device" ? this.renderDevice() : this.renderInfo();
    return html`<section class="fp" style=${frame} role="dialog" aria-label="${i.tag} フェースプレート">
      <header style="background:${c.header}">
        <h2>${i.tag}</h2><span class="desc" style="color:${c.textSub}">${i.description}</span>
        <button aria-label="閉じる" @click=${this.close}>×</button>
      </header>
      ${tunable.length ? html`<div class="tabs" role="tablist" aria-label="表示の切り替え" style="border-bottom:1.5px solid ${c.equipmentLine}">
        ${(["run", "tune"] as const).map((k) => html`<button role="tab" aria-selected=${String(tab === k)} @click=${() => { this.tab = k; this.message = null; }}
          style="background:${tab === k ? c.panel : c.header};color:${c.text};border:1.5px solid ${c.equipmentLine};border-bottom:${tab === k ? `1.5px solid ${c.panel}` : "0"};font-weight:${tab === k ? 700 : 400}">${k === "run" ? "運転" : "調整"}</button>`)}
        <span class="note" style="color:${c.textSub};margin-left:auto">エンジニアモード</span>
      </div>` : nothing}
      <div class="body">
        ${this.stale ? html`<p class="msg" style="font-weight:700">⌁ 通信断のため表示は最後の値で、操作できません</p>` : nothing}
        ${body}
        <div class="msg" role="status" style="color:${this.message?.ok ? c.text : c.limitMarker}">${this.message?.text ?? ""}</div>
        ${this.renderOpeMark()}
      </div>
      ${this.renderPopup()}
    </section>`;
  }

  // ---------- 部品 ----------

  private btnStyle(on: boolean) {
    const c = this.colors;
    return `background:${on ? c.equipmentLine : c.panel};color:${on ? "#fff" : c.text};border:1.5px solid ${c.equipmentLine};`;
  }

  private chip(label: string, value: string, strong = false) {
    const c = this.colors;
    return html`<span class="chip" style="color:${c.textSub}">${label}<b style="background:${strong ? c.equipmentLine : "#fff"};color:${strong ? "#fff" : c.text};border:1px solid ${c.equipmentLine}">${value}</b></span>`;
  }

  /** 操作のポップアップ。OK で実行、キャンセル・Esc で閉じる */
  private renderPopup() {
    const p = this.pending;
    if (!p) return nothing;
    const c = this.colors;
    const chk = this.check(p);
    return html`<div class="overlay" @keydown=${(e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), (this.pending = null))}>
      <div class="popup" role="alertdialog" aria-modal="true" aria-label=${p.label} style="background:#fff;border:2px solid ${c.equipmentLine}">
        <div class="ptitle">${p.label}</div>
        ${p.input
          ? html`<div class="row" style="margin-top:10px">
              <span style="font-size:13px;color:${c.textSub}">現在 ${p.input.initial}${p.input.unit ? ` ${p.input.unit}` : ""}　→</span>
              <input id="popup-input" type="text" inputmode=${p.input.type === "number" ? "decimal" : "text"} .value=${this.popupValue}
                @input=${(e: Event) => { this.popupValue = (e.target as HTMLInputElement).value; this.schedulePredict(); }}
                style="width:${p.input.type === "number" ? 110 : 220}px;${p.input.type === "text" ? "text-align:left;font-family:inherit;" : ""}" aria-label="新しい値"/>
              <span style="font-size:13px;color:${c.textSub}">${p.input.unit ?? ""}</span>
            </div>
            ${p.input.hint ? html`<p class="note" style="color:${c.textSub}">${p.input.hint}</p>` : nothing}
            ${chk.text ? html`<p class="note chk ${chk.level}" role=${chk.level === "block" ? "alert" : "status"} style="border-left:4px solid ${chk.level === "block" ? c.limitMarker : c.alarmMedium};padding-left:8px;color:${c.text}">${chk.level === "block" ? "入力できません：" : "注意："}${chk.text}</p>` : nothing}
            ${p.predict && this.source.predict ? this.renderPrediction() : nothing}`
          : html`<p style="font-size:14px;margin:8px 0 0">実行しますか？</p>`}
        <div class="row" style="margin-top:14px;justify-content:flex-end">
          <button class="op" style=${this.btnStyle(false)} @click=${() => (this.pending = null)}>キャンセル</button>
          <button class="op" style=${this.btnStyle(chk.level !== "block")} ?disabled=${chk.level === "block"} @click=${this.run}>OK</button>
        </div>
      </div></div>`;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    // エンジニアモードを外したとき・別の機器を開いたときは運転タブに戻す（EM-4）
    if ((changed.has("role") && this.role !== "engineer") || changed.has("instance")) this.tab = "run";
  }

  protected updated(): void {
    // ポップアップを開いたら入力欄（なければ キャンセル）にフォーカス
    if (this.pending && this.focusPopup) {
      this.focusPopup = false;
      const el = (this.renderRoot.querySelector("#popup-input") ?? this.renderRoot.querySelector(".popup button")) as HTMLElement | null;
      el?.focus();
    }
  }

  /** 操作前の予測（②）：過去 10 分の実績と、この先 10 分の予測（変更した場合／しない場合） */
  private renderPrediction() {
    const c = this.colors;
    const src = this.definition.instances.find((x) => x.tag === this.instance.params.pvSource);
    if (!src) return nothing;
    const P = withLiveLimits(src.params, (a) => this.v(a, src.tag));
    const hist = this.v<{ pv: number[] }>("history")?.pv ?? [];
    const w = 360, h = 120, mid = w / 2;
    const pr = this.prediction;
    const newSp = Number(this.popupValue);
    // 縦軸は値が動く範囲に合わせて拡大する（レンジ全幅だと変化が見えないため）。レンジの外には広げない
    const pts = [...hist, ...(pr ? [...pr.current.pv, ...pr.proposed.pv] : []), ...(Number.isFinite(newSp) ? [newSp] : [])];
    const span = P.rangeHi! - P.rangeLo!;
    const pad = Math.max(span * 0.04, (Math.max(...pts) - Math.min(...pts)) * 0.25);
    const lo = Math.max(P.rangeLo!, Math.min(...pts) - pad), hi = Math.min(P.rangeHi!, Math.max(...pts) + pad);
    const Y = (v: number) => h - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * h;
    const al = Object.fromEntries(Object.entries(P.alarms ?? {}).filter(([, a]) => a && a.limit >= lo && a.limit <= hi)) as typeof P.alarms & object;
    return html`<div style="margin-top:10px">
      <div class="note" style="color:${c.textSub}">予測（シミュレーション）　━ 変更した場合　┅ 変更しない場合　｜ 今</div>
      <svg width=${w} height=${h} viewBox="0 0 ${w} ${h}" style="background:#fff;border:1px solid ${c.textSub}" aria-label="PV の予測トレンド">
        ${(["hh", "h", "l", "ll"] as const).filter((k) => (al as Record<string, unknown>)[k]).map((k) => svg`<line x1="0" y1=${Y(al[k]!.limit)} x2=${w} y2=${Y(al[k]!.limit)} stroke=${c.limitMarker} stroke-width="1" stroke-opacity="0.5" stroke-dasharray="2 3"/>
          <text x="3" y=${Y(al[k]!.limit) - 2} font-size="9" fill=${c.limitMarker}>${k.toUpperCase()}</text>`)}
        <line x1=${mid} y1="0" x2=${mid} y2=${h} stroke=${c.textSub} stroke-width="1"/>
        ${Number.isFinite(newSp) ? svg`<line x1=${mid} y1=${Y(newSp)} x2=${w} y2=${Y(newSp)} stroke=${c.spMarker} stroke-width="1" stroke-dasharray="1 3"/>
          <text x=${w - 4} y=${Y(newSp) - 3} font-size="9" fill=${c.textSub} text-anchor="end">新しい SP</text>` : nothing}
        <text x="4" y="10" font-size="9" fill=${c.textSub}>${hi.toFixed(span < 10 ? 2 : 1)}</text>
        <text x="4" y=${h - 18} font-size="9" fill=${c.textSub}>${lo.toFixed(span < 10 ? 2 : 1)}</text>
        ${polyline(hist, 0, 0, mid, h, lo, hi, c.trendPv, 1.8)}
        ${pr ? polyline([hist.at(-1) ?? pr.current.pv[0], ...pr.current.pv], mid, 0, mid, h, lo, hi, c.trendSp, 1.6, "5 4") : nothing}
        ${pr ? polyline([hist.at(-1) ?? pr.proposed.pv[0], ...pr.proposed.pv], mid, 0, mid, h, lo, hi, c.trendPv, 2.2) : nothing}
        <text x="4" y=${h - 4} font-size="10" fill=${c.textSub}>−10分</text>
        <text x=${w - 4} y=${h - 4} font-size="10" fill=${c.textSub} text-anchor="end">＋10分</text>
      </svg>
      ${pr ? nothing : html`<div class="note" style="color:${c.textSub}">値を入力すると予測を表示します</div>`}
      <div class="note" style="color:${c.textSub}">予測はシミュレーターによる目安です。実際の動きとは異なることがあります。</div>
    </div>`;
  }

  /** 設定値・パラメーターの変更履歴（③。操作の記録は SOE の役割なので出さない） */
  private renderChangeLog() {
    const c = this.colors;
    const log = this.v<ChangeEntry[]>("changeLog") ?? [];
    const names: Record<string, string> = { sp: "SP", pb: "PB", ti: "TI", td: "TD", mvLo: "MV下限", mvHi: "MV上限", limitHH: "HH", limitH: "H", limitL: "L", limitLL: "LL", hysteresis: "ヒステリシス" };
    return html`<div style="margin-top:6px">
      <div class="note" style="color:${c.textSub}">変更履歴（SP・パラメーター）</div>
      ${log.length
        ? log.slice(0, 3).map((e) => html`<div style="font-size:12px;font-family:monospace">${e.time}　${names[e.attr] ?? e.attr}　${e.from} → ${e.to}　<span style="color:${c.textSub}">${e.by === "engineer" ? "エンジニア" : e.by === "external" ? "画面以外" : "運転員"}</span></div>`)
        : html`<div style="font-size:12px;color:${c.textSub}">変更はありません</div>`}
    </div>`;
  }

  /** 調整タブ（OP-8）：エンジニアの項目。操作は運転タブと同じダブルクリック → OK。警告は出さず、あり得ない値だけ止める */
  private renderTuning() {
    const c = this.colors, i = this.instance;
    const items = tuningParams(i, this.registry);
    const get = (a: string) => this.v<unknown>(a);
    return html`
      <table class="tune" aria-label="調整項目">
        ${items.map((it) => {
          const cur = this.v<number>(it.attribute);
          const shown = typeof cur === "number" ? String(cur) : "----";
          return html`<tr>
            <td style="color:${c.textSub}">${it.label}</td>
            <td style="text-align:right;font-family:monospace;font-weight:600;font-size:16px;color:${c.value}">${this.stale ? "----" : shown}</td>
            <td style="color:${c.textSub};width:28px">${it.unit}</td>
            <td style="text-align:right;width:72px">${this.opBtn("変更", {
              label: `${it.label}を変更`, attr: it.attribute,
              input: { type: "number", initial: shown === "----" ? "" : shown, unit: it.unit },
              rule: (v) => checkParam(i, it.attribute, v, get),
            }, { disabled: this.stale || typeof cur !== "number", extraStyle: "min-width:60px;height:28px;font-size:13px;" })}</td>
          </tr>`;
        })}
      </table>
      <p class="note" style="color:${c.textSub}">操作はダブルクリック → ポップアップで OK。あり得ない値（範囲外・順序の誤り）だけ止めます</p>
      ${this.renderChangeLog()}`;
  }

  private renderOpeMark() {
    const c = this.colors, cur = this.v<string>("opeMark") ?? "";
    return html`<div style="margin-top:10px">
      <div class="note" style="color:${c.textSub}">オペレーションマーク</div>
      <div class="row">
        <span style="min-width:200px;border:1px dashed ${c.equipmentLine};border-radius:3px;padding:2px 10px;font-size:14px;background:#fff">${cur || "（なし）"}</span>
        ${this.opBtn("変更", { label: "オペレーションマークを変更", attr: "opeMark", input: { type: "text", initial: cur, hint: "例：点検中、使用禁止。空にすると外します" } }, { disabled: this.stale, extraStyle: "min-width:60px;height:28px;font-size:13px;" })}
      </div></div>`;
  }

  private trend(series: { data: number[]; lo: number; hi: number; color: string; width: number; dash?: string }[], w: number, h: number) {
    const c = this.colors;
    return svg`<svg width=${w} height=${h} viewBox="0 0 ${w} ${h}" style="background:#fff;border:1px solid ${c.textSub}">
      ${[1, 2, 3].map((k) => svg`<line x1="0" y1=${(h * k) / 4} x2=${w} y2=${(h * k) / 4} stroke=${c.trendGrid}/>`)}
      ${series.map((s) => polyline(s.data, 0, 0, w, h, s.lo, s.hi, s.color, s.width, s.dash ?? "none"))}
    </svg>`;
  }

  // ---------- 調節計（DCS 型。1本の目盛に PV・SP・MV・警報設定値・出力リミット：G-4） ----------

  private renderPid() {
    const c = this.colors, s = this.settings, i = this.instance;
    const src = this.definition.instances.find((x) => x.tag === i.params.pvSource)!;
    const P = withLiveLimits(src.params, (a) => this.v(a, src.tag)), lo = P.rangeLo!, hi = P.rangeHi!, eu = P.eu ?? "";
    const mode = this.v<string>("mode") ?? "";
    const pv = this.v<number | null>("pv"), sp = this.v<number>("sp") ?? lo, mv = this.v<number>("mv") ?? 0;
    const badPv = this.v("pvQuality") === "bad";
    const mvLo = this.v<number>("mvLo") ?? 0, mvHi = this.v<number>("mvHi") ?? 100;
    const pvAlarm = worstAlarm([...(this.v<AlarmEntry[]>("alarms", src.tag) ?? []), ...(this.v<AlarmEntry[]>("alarms") ?? [])]);
    const valveTag = typeof i.params.outputValve === "string" ? i.params.outputValve : "";
    const vOpen = this.v<number>("valveOpen"), vPos = this.v<number | null>("valvePos"), vMode = this.v<string>("valveMode");
    const blk = this.v<string>("blockStatus") ?? "NR";
    const hist = this.v<{ pv: number[]; sp: number[]; mv: number[] }>("history") ?? { pv: [], sp: [], mv: [] };
    const ctx: DrawCtx = { s, c, stale: this.stale };
    const lim = (i.params.changeLimits ?? {}) as { sp?: { warn: number; max?: number }; mv?: { warn: number; max?: number } };

    // 目盛（180×330）
    const gx = 52, gy = 22, gh = 290, gw = 22;
    const Y = (v: number) => gy + gh - ((v - lo) / (hi - lo)) * gh;
    const Ym = (v: number) => gy + gh - (v / 100) * gh;
    const mx = gx + gw + 46;
    const gauge = svg`<svg width="180" height="330" viewBox="0 0 180 330" aria-label="PV・SP・MV の目盛">
      <rect x=${gx} y=${gy} width=${gw} height=${gh} fill=${c.barTrack} stroke=${c.textSub}/>
      ${[0, 1, 2, 3, 4].map((k) => svg`<line x1=${gx - 6} y1=${gy + (gh * k) / 4} x2=${gx} y2=${gy + (gh * k) / 4} stroke=${c.textSub}/>
        <text x=${gx - 18} y=${gy + (gh * k) / 4 + 4} font-size="11" fill=${c.textSub} text-anchor="end">${(hi - ((hi - lo) * k) / 4).toFixed(1)}</text>`)}
      ${!badPv && typeof pv === "number" && !this.stale ? svg`<rect x=${gx + 3} y=${Y(pv)} width=${gw - 6} height=${gy + gh - Y(pv)} fill=${c.barNormal} stroke=${c.equipmentLine} stroke-width="0.8"/>` : nothing}
      ${limitMarksV(ctx, gx + gw, gy, gh, lo, hi, P.alarms ?? {}, 1)}
      <polygon points="${gx - 1},${Y(sp)} ${gx - 13},${Y(sp) - 7} ${gx - 13},${Y(sp) + 7}" fill="#fff" stroke=${c.spMarker} stroke-width="2"/>
      <line x1=${mx} y1=${gy} x2=${mx} y2=${gy + gh} stroke=${c.trendGrid}/>
      ${[mvLo, mvHi].map((m) => svg`<line x1=${mx - 5} y1=${Ym(m)} x2=${mx + 5} y2=${Ym(m)} stroke=${c.equipmentLine} stroke-width="2"/>`)}
      <polygon points="${mx + 1},${Ym(mv)} ${mx + 13},${Ym(mv) - 7} ${mx + 13},${Ym(mv) + 7}" fill=${c.equipmentLine}/>
      ${typeof vPos === "number" && !this.stale ? svg`<polygon points="${mx - 1},${Ym(Math.min(100, Math.max(0, vPos)))} ${mx - 13},${Ym(Math.min(100, Math.max(0, vPos))) - 7} ${mx - 13},${Ym(Math.min(100, Math.max(0, vPos))) + 7}" fill="none" stroke=${c.equipmentLine} stroke-width="1.5"><title>弁の実開度</title></polygon>` : nothing}
      <text x=${gx - 7} y="12" font-size="10" fill=${c.textSub} text-anchor="middle">SP</text>
      <text x=${mx} y="12" font-size="10" fill=${c.textSub} text-anchor="middle">MV</text>
      <text x=${mx + 18} y=${gy + 10} font-size="11" fill=${c.textSub}>OPN</text>
      <text x=${mx + 18} y=${gy + gh} font-size="11" fill=${c.textSub}>CLS</text>
    </svg>`;

    const fmt = (v: unknown, l: number, h: number, u: string) => (this.stale || typeof v !== "number" ? "----" : formatValue(s, v, l, h, u));
    const canMv = mode === "MAN" && !this.stale;
    return html`
      <div class="row" style="justify-content:space-between">
        ${this.source.canWrite && !this.source.canWrite({ instance: this.instance.tag, attribute: "mode" })
          ? html`<div class="row">${this.chip("モード", this.stale ? "----" : mode)}</div>`
          : html`<div class="row" role="group" aria-label="モード">
          ${["MAN", "AUT", "CAS"].map((m) => this.opBtn(m, { label: `モードを ${mode} → ${m} に切り替える`, attr: "mode", value: m }, { on: mode === m, disabled: this.stale || mode === m }))}
        </div>`}
        <div class="row">${this.chip("ブロック", blk, blk !== "NR")}${this.chip("警報", pvAlarm ? pvAlarm.kind : "NR", !!pvAlarm)}</div>
      </div>
      <div class="grid" style="margin-top:10px">
        <div>
          ${[["PV", pv, eu, lo, hi], ["SP", sp, eu, lo, hi], ["MV", mv, "%", 0, 100]].map(([lab, v, u, l, h]) => html`<div>
            <label style="color:${c.textSub}">${lab}</label><span class="num ${lab === "PV" ? "pv" : ""}" style="color:${c.value}">${lab === "PV" && badPv ? "BAD" : fmt(v, l as number, h as number, u as string)}</span>
            <span class="unit" style="color:${c.textSub}">${u}</span></div>`)}
          ${typeof vOpen === "number"
            ? html`<div class="note" style="color:${c.textSub}" aria-label="出力の弁">${valveTag} 開度 <span style="color:${c.value}">${fmt(vOpen, 0, 100, "%")}</span> %${typeof vPos === "number" ? html`・実開度 <span style="color:${c.value}">${fmt(vPos, 0, 100, "%")}</span> %` : nothing}${vMode === "MAN" ? html`（弁 MAN）` : nothing}</div>`
            : nothing}
          ${gauge}
        </div>
        <div>
          <div class="note" style="color:${c.textSub}">直近${s.trend.faceplateMinutes}分　━PV　┅SP　─MV(%)</div>
          ${this.trend([
            { data: hist.mv, lo: 0, hi: 100, color: c.trendMv, width: 1.4 },
            { data: hist.sp, lo, hi, color: c.trendSp, width: 1.6, dash: "6 4" },
            ...(badPv ? [] : [{ data: hist.pv, lo, hi, color: c.trendPv, width: 2 }]),
          ], 250, 170)}
          <div class="row" style="margin-top:14px">
            ${this.opBtn("SP 変更", { label: "SP を変更", attr: "sp", predict: true, range: [lo, hi], limits: lim.sp,
                input: { type: "number", initial: sp.toFixed(hi - lo < 10 ? 2 : 1), unit: eu, hint: `レンジ ${lo}〜${hi} ${eu}${lim.sp ? `　1回の変更幅：注意 ±${lim.sp.warn}${lim.sp.max !== undefined ? `、上限 ±${lim.sp.max}` : ""} ${eu}` : ""}` } },
                { disabled: this.stale || mode === "CAS", extraStyle: "min-width:110px;" })}
            ${this.opBtn("MV 変更", { label: "MV を変更", attr: "mv", range: [mvLo, mvHi], limits: lim.mv,
                input: { type: "number", initial: mv.toFixed(1), unit: "%", hint: `${mvLo}〜${mvHi} %${lim.mv ? `　1回の変更幅：注意 ±${lim.mv.warn}${lim.mv.max !== undefined ? `、上限 ±${lim.mv.max}` : ""} %` : ""}` } },
                { disabled: !canMv, extraStyle: "min-width:110px;" })}
          </div>
          <p class="note" style="color:${c.textSub}">操作はダブルクリック → ポップアップで OK</p>
          ${!canMv && !this.stale && (!this.source.canWrite || this.source.canWrite({ instance: this.instance.tag, attribute: "mv" }))
            ? html`<p class="note" style="color:${c.textSub}">MV は MAN のときだけ変更できます</p>`
            : nothing}
        </div>
      </div>
      ${this.renderChangeLog()}`;
  }

  // ---------- 機器（ポンプ・弁）：インターロックの原因と解除条件（G-5） ----------

  private renderDevice() {
    const c = this.colors, i = this.instance;
    const kind = this.isPump ? "pump" : "onOffValve";
    const state = this.v<string>("state");
    const il = this.v<boolean>("interlock");
    const labels = this.isPump ? ["起動", "停止"] : ["開", "閉"];
    const al = worstAlarm(this.v<AlarmEntry[]>("alarms"));
    const transit = state === "transit" && !this.stale;
    // 既存の PLC には無い値（null）がある：その表示は出さない（0 と見せない）
    const hasTravel = this.v<number>("travel") != null;
    const travel = this.v<number>("travel") ?? 0, remain = this.v<number>("transitRemaining") ?? 0;
    const stroke = i.params.strokeTime as number | undefined;
    const ends = this.isPump ? ["停止", "運転"] : ["閉", "開"];
    return html`
      <div class="row">
        ${this.chip("状態", this.stale ? "----" : stateText(kind, state, this.v<string>("target")))}
        ${this.chip("モード", this.v<string>("mode") ?? "")}
        ${this.chip("ブロック", il ? "IL" : "NR", !!il)}
        ${this.chip("警報", al ? al.kind : "NR", !!al)}
      </div>
      ${transit && hasTravel ? html`<div class="progress" style="margin-top:12px" aria-label="動作の進み具合">
          <div class="note" style="display:flex;justify-content:space-between;color:${c.textSub}"><span>${this.isPump ? "進み具合" : "開度"}</span>
            <span class="num" style="font-size:var(--t-u);width:auto;color:${c.text}">${this.isPump ? "" : `${Math.round(travel)} %　`}残り ${Math.max(0, Math.ceil(remain))} s</span></div>
          <div style="height:10px;background:${c.barTrack};border:1px solid ${c.textSub};position:relative"><div style="position:absolute;left:0;top:0;bottom:0;width:${Math.max(0, Math.min(100, travel))}%;background:${c.equipmentLine}"></div></div>
          <div class="note" style="display:flex;justify-content:space-between;color:${c.textSub}"><span>${ends[0]}</span>${stroke ? html`<span>ストローク ${stroke} s</span>` : nothing}<span>${ends[1]}</span></div>
        </div>` : nothing}
      <div class="row" style="margin-top:18px;gap:16px">
        ${labels.map((lb, k) => {
          const blocked = !!il && k === 0;
          return this.opBtn(lb, { label: `${i.tag} を${lb}する`, attr: "command", value: k === 0 ? "on" : "off" }, {
            disabled: blocked || this.stale, cls: blocked ? "inhibit" : "", describedBy: blocked ? "inhibit-reason" : undefined,
            extraStyle: "height:40px;min-width:104px;font-size:16px;",
          });
        })}
        ${il ? html`<span id="inhibit-reason" class="note" style="color:${c.textSub}">インターロック中は${labels[0]}できません</span>` : nothing}
      </div>
      ${this.interlocks.map(({ def, state: st }) => this.renderInterlock(def, st))}
      ${this.v("runHours") !== undefined
        ? html`<p class="note" style="color:${c.textSub};font-size:13px">運転時間 ${this.v("runHours") == null ? "—" : Number(this.v("runHours")).toLocaleString()} h　${this.isPump ? "起動" : "開"}回数 ${this.v("starts") ?? "—"} 回</p>`
        : nothing}`;
  }

  private renderInterlock(def: InterlockDef, st?: InterlockState) {
    const c = this.colors, active = !!st?.active;
    const act = { close: "閉", open: "開", stop: "停止", start: "起動" };
    return html`<div class="il ${active ? "active" : ""}" style="border-color:${c.equipmentLine};background:#fff">
      <h3>インターロック ${def.id}　${active ? "動作中" : "正常"}</h3>
      <div class="note" style="color:${c.textSub}">${def.description}</div>
      <dl style="margin:0">
        <dt>原因</dt>
        ${def.causes.map((cause) => {
          const on = st?.causes[cause.tag];
          const first = st?.firstOut === cause.tag;
          return html`<dd>${first ? html`<span class="first" style="background:${c.equipmentLine};color:#fff">最初</span>` : nothing}<b>${cause.tag}</b>　${cause.text}
            <div class="note" style="color:${c.textSub}">${on ? "継続中" : active ? "復帰済み" : "正常"}${first && st?.firstOutTime ? `　動作 ${st.firstOutTime}` : ""}</div></dd>`;
        })}
        <dt>動作</dt><dd>${def.actions.map((a) => `${a.tag} ${act[a.action]}`).join("、")}</dd>
        <dt>解除条件</dt><dd>${def.reset.text}</dd>
      </dl>
      ${active && def.reset.mode === "manual"
        ? this.opBtn(`リセット${st?.resetReady ? "" : "（条件未成立）"}`, { label: `インターロック ${def.id} をリセットする`, attr: "resetRequest", value: true, tag: def.id },
            { on: !!st?.resetReady, disabled: !st?.resetReady || this.stale, extraStyle: "margin-top:8px;min-width:190px;" })
        : nothing}
    </div>`;
  }

  // ---------- 指示計・スイッチ（表示だけ） ----------

  private renderInfo() {
    const c = this.colors, s = this.settings, p = withLiveLimits(this.instance.params, (a) => this.v(a));
    const list = this.v<AlarmEntry[]>("alarms") ?? [];
    const isAnalog = typeof p.rangeLo === "number";
    const pv = this.v<number | null>("pv");
    const ctx: DrawCtx = { s, c, stale: this.stale };
    return html`
      <div class="row">
        ${isAnalog
          ? html`<span class="num" style="font-size:32px;width:auto;color:${c.value}">${this.stale ? "----" : this.v("quality") === "bad" || typeof pv !== "number" ? "BAD" : formatValue(s, pv, p.rangeLo!, p.rangeHi!, p.eu)}</span>
              <span style="color:${c.textSub}">${p.eu}</span>${this.chip("品質", String(this.v("quality") ?? "-"), this.v("quality") !== "good")}`
          : this.chip("状態", this.stale ? "----" : this.v("active") ? String(p.activeText ?? "動作") : String(p.normalText ?? "正常"), !!this.v("active"))}
      </div>
      ${isAnalog
        ? html`<p class="note" style="color:${c.textSub}">レンジ ${p.rangeLo}〜${p.rangeHi} ${p.eu}　警報設定値 ${(["hh", "h", "l", "ll"] as const).filter((k) => p.alarms?.[k]).map((k) => `${k.toUpperCase()} ${p.alarms![k]!.limit}（優先度 ${p.alarms![k]!.priority}）`).join("　")}</p>
          <div class="note" style="color:${c.textSub}">トレンド 直近${s.trend.faceplateMinutes}分</div>
          ${this.trend([{ data: this.v<number[]>("history") ?? [], lo: p.rangeLo!, hi: p.rangeHi!, color: c.trendPv, width: 2 }], 440, 170)}`
        : nothing}
      <div style="margin-top:12px">
        ${list.length
          ? list.map((a) => html`<div class="row" style="font-size:14px;margin:4px 0">
              <svg width="34" height="34" viewBox="0 0 34 34">${alarmMark(ctx, 17, 17, a)}</svg>
              <span style="font-family:monospace">${a.time}</span><span>${a.text}（${a.kind}）${a.by === "node-red" ? html`<span style="color:${c.textSub}">　判定：Node-RED</span>` : nothing}</span><span style="color:${c.textSub}">${a.acked ? "確認済み" : "未確認"}</span></div>`)
          : html`<p class="note" style="color:${c.textSub}">警報はありません</p>`}
        ${list.some((a) => !a.acked)
          ? this.opBtn("警報確認", { label: `${this.instance.tag} の警報を確認する`, attr: "ack", value: true }, { on: true, disabled: this.stale })
          : nothing}
      </div>`;
  }
}

customElements.define("picot-faceplate", PicotFaceplate);

declare global {
  interface HTMLElementTagNameMap {
    "picot-faceplate": PicotFaceplate;
  }
}
