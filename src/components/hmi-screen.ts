import { LitElement, css, html, svg, type PropertyValues } from "lit";
import type { AlarmEntry, AnnotationText, AttrValue, DataSource, InstanceDef, InterlockState, LayoutDef, ScreenDef, SourceStatus, Writer } from "../core/types";
import { TemplateRegistry } from "../core/templates";
import { themedColors, typo, type Settings } from "../core/settings";
import { withLiveLimits } from "../core/paramRules";
import { alarmMark, analogBar, bubble, chip, controlValve, deviceProgress, discreteDevice, flowArrow, limitMarksV, stateText, valueText, vesselDetail, vesselPath, worstAlarm, type DrawCtx, type RotatingKind } from "./symbols";
import "./faceplate";

/**
 * <picot-hmi-screen>：画面定義 JSON とデータ源から L2 の画面を描く。
 * 画面は表示と操作要求の受け付けだけを行い、判断はデータ源（PLC 側）に任せる（基本設計 H-1）。
 * 機器を押すとフェースプレートを開く（OP-1）。
 */
export class PicotHmiScreen extends LitElement {
  static properties = {
    definition: { attribute: false },
    settings: { attribute: false },
    source: { attribute: false },
    theme: { type: String },
    role: { type: String },
    annotations: { attribute: false },
    showPins: { type: Boolean, attribute: "show-pins" },
    open: { state: true },
    pinOpen: { state: true },
    narrow: { state: true },
  };

  definition!: ScreenDef;
  settings!: Settings;
  source!: DataSource;
  theme?: string;
  role: Writer = "operator";
  open: string | null = null;
  /** 解説ピンの文章。渡したときだけピンを出せる（PICOT サイトのデモ用。実機の画面では使わない） */
  annotations?: AnnotationText[];
  showPins = false;
  pinOpen: string | null = null;
  /** 幅が狭い（スマホ）とき、フェースプレートは画面の下に全幅で開く */
  narrow = false;
  private ro?: ResizeObserver;

  private reg = new TemplateRegistry();
  private vals = new Map<string, AttrValue>();
  private unsubs: (() => void)[] = [];
  private status: SourceStatus = "connected";
  private raf = 0;

  static styles = css`
    :host { display: block; position: relative; container-type: inline-size; }
    .wrap { position: relative; width: 100%; }
    svg { display: block; width: 100%; height: auto; user-select: none; }
    .hit { cursor: pointer; }
    .hit:focus { outline: none; }
    .hit:focus-visible .focus-ring, .hit:hover .focus-ring { stroke: #1b5e9e; stroke-opacity: 0.6; }
    picot-faceplate { position: absolute; }
    .narrow picot-faceplate { position: relative; left: 0 !important; top: 0 !important; width: 100% !important; margin-top: 8px; }
    .pop { position: absolute; z-index: 5; width: min(320px, 92%); box-sizing: border-box; padding: 12px 14px; border-radius: 6px;
      background: #fff; color: #1a1a1a; border: 1.5px solid var(--pin); box-shadow: 0 6px 18px #00000033;
      font: 14px/1.7 "Noto Sans JP", "Hiragino Sans", sans-serif; }
    .pop h3 { margin: 0 32px 4px 0; font-size: 15px; line-height: 1.4; }
    .pop p { margin: 0; }
    .pop a { color: var(--pin); font-size: 13px; display: inline-block; margin-top: 6px; }
    .pop button { position: absolute; right: 6px; top: 4px; border: 0; background: none; font-size: 20px; cursor: pointer; color: inherit; }
    .narrow .pop { left: 4% !important; right: 4%; width: auto; }
    .pin-hit { cursor: pointer; }
    .pin-hit:focus-visible circle { stroke: #1a1a1a; stroke-width: 3; }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.ro = new ResizeObserver(() => {
      const n = this.getBoundingClientRect().width < 720;
      if (n !== this.narrow) this.narrow = n;
    });
    this.ro.observe(this);
  }

  // ---------- データの購読 ----------

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("source") || changed.has("definition")) this.resubscribe();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ro?.disconnect();
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
  }

  private resubscribe(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.vals.clear();
    if (!this.source || !this.definition) return;
    const sub = (instance: string, attribute: string) =>
      this.unsubs.push(
        this.source.subscribe({ instance, attribute }, (v) => {
          this.vals.set(`${instance}.${attribute}`, v);
          this.schedule();
        }),
      );
    sub("$system", "time");
    sub("$system", "alarms");
    sub("$system", "alarmJudge");
    for (const i of this.definition.instances) {
      if (!this.reg.has(i.template)) continue;
      for (const a of this.reg.resolve(i.template).attributes) sub(i.tag, a.name);
    }
    for (const il of this.definition.interlocks ?? []) sub(il.id, "state");
    this.status = this.source.status;
    this.unsubs.push(this.source.onStatus((s) => { this.status = s; this.schedule(); }));
  }

  /** 値が続けて届いても描き直しは 1 フレームに 1 回 */
  private schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.requestUpdate();
    });
  }

  /** 属性の値。通信断のときは stale として扱う */
  val<T = unknown>(tag: string, attr: string): T | undefined {
    return this.vals.get(`${tag}.${attr}`)?.value as T | undefined;
  }

  get stale(): boolean {
    return this.status !== "connected";
  }

  // ---------- 描画 ----------

  render() {
    if (!this.definition || !this.settings) return html``;
    const s = this.settings, d = this.definition;
    const c = themedColors(s, this.theme ?? s.theme);
    const ctx: DrawCtx = { s, c, stale: this.stale };
    const { width: W, height: H } = s.screen.canvas;
    const inst = new Map(d.instances.map((i) => [i.tag, i]));
    const lay = new Map(d.layout.map((l) => [l.tag, l]));
    const vessels = new Map(d.statics.filter((x) => x.type === "vessel").map((x) => [x.id, x]));
    const point = (ref: unknown): [number, number] => {
      if (ref && typeof ref === "object") return [(ref as { x: number }).x, (ref as { y: number }).y];
      const r = String(ref);
      if (r.includes(".")) {
        const [id, port] = r.split(".");
        return vessels.get(id)!.ports![port];
      }
      const l = lay.get(r)!;
      return [l.x, l.y];
    };
    const pidFor = (tag: string) => d.instances.find((i) => i.template === "PidController" && i.params.pvSource === tag);
    const R = s.size.instrumentRadius;

    // 配管・信号線
    const lines = d.statics
      .filter((x) => x.type === "pipe" || x.type === "signal")
      .map((x) => {
        const pts = [point(x.from), ...(x.via ?? []), point(x.to)];
        if (x.type === "signal") {
          const clip = (ref: unknown, idx: number, nb: number) => {
            if (typeof ref !== "string" || !lay.has(ref)) return;
            const l = lay.get(ref)!;
            if (l.symbol === "controlValve") return void (pts[idx] = [l.x, l.y - 46]);
            const p0 = pts[idx], p1 = pts[nb];
            pts[idx] = [p0[0] + Math.sign(p1[0] - p0[0]) * R, p0[1] + Math.sign(p1[1] - p0[1]) * R];
          };
          clip(x.from, 0, 1);
          clip(x.to, pts.length - 1, pts.length - 2);
        }
        const dd = pts.map((p, k) => `${k ? "L" : "M"}${p[0]},${p[1]}`).join(" ");
        if (x.type === "signal") return svg`<path d=${dd} fill="none" stroke=${c.signal} stroke-width="1.5" stroke-dasharray=${s.size.signalDash.join(" ")}/>`;
        // 名前は座標で指した端（受入元・払い出し先）に置く。端の区間が縦なら線の横、横なら線の上
        const atFrom = typeof x.from === "object";
        const [lx, ly] = atFrom ? pts[0] : pts[pts.length - 1];
        const [nx] = atFrom ? pts[1] : pts[pts.length - 2];
        const vertical = nx === lx;
        const label = !x.label ? null
          : vertical ? svg`<text x=${lx + 10} y=${ly + 4} font-size=${s.size.fontLabel} fill=${c.textSub}>${x.label}</text>`
          : svg`<text x=${lx} y=${ly - 12} font-size=${s.size.fontLabel} fill=${c.textSub} text-anchor=${atFrom ? "start" : "end"}>${x.label}</text>`;
        // 矢印は一番長い区間の真ん中、ライン番号は一番長い横の区間の上
        const segs = pts.slice(1).map((q, k) => ({ a: pts[k], b: q, len: Math.abs(q[0] - pts[k][0]) + Math.abs(q[1] - pts[k][1]) }));
        const long = segs.reduce((m, g) => (g.len > m.len ? g : m), segs[0]);
        const arrow = x.arrow && long && long.len > 0 ? flowArrow(ctx, (long.a[0] + long.b[0]) / 2, (long.a[1] + long.b[1]) / 2, long.b[0] - long.a[0], long.b[1] - long.a[1]) : null;
        const hz = segs.filter((g) => g.a[1] === g.b[1]).reduce<(typeof segs)[number] | null>((m, g) => (!m || g.len > m.len ? g : m), null);
        const lineNo = x.lineNo && hz ? svg`<text x=${hz.a[0] + (hz.b[0] - hz.a[0]) * 0.3} y=${hz.a[1] + 20} font-size=${s.size.fontLabel - 3} font-family="monospace" fill=${c.textSub} text-anchor="middle">${x.lineNo}</text>` : null;
        return svg`<path d=${dd} fill="none" stroke=${c.pipe} stroke-width=${s.size.pipeWidth}/>${arrow}${lineNo}${label}`;
      });

    // 取出し線（水平・垂直）
    const taps = d.layout
      .filter((l) => l.tap)
      .map((l) => {
        const [tx, ty] = l.tap!;
        const [ex, ey] = tx === l.x ? [l.x, l.y + Math.sign(ty - l.y) * R] : [l.x + Math.sign(tx - l.x) * R, l.y];
        return svg`<line x1=${tx} y1=${ty} x2=${ex} y2=${ey} stroke=${c.signal} stroke-width="1.5"/>`;
      });

    // タンク
    const tanks = [...vessels.values()].map((t) => {
      // 液面の計器が無い容器（熱交換器など）は、枠と名前だけ
      const outline = vesselPath(t.shape, t.x!, t.y!, t.width!, t.height!);
      if (!t.levelFrom || !inst.has(t.levelFrom)) {
        return svg`<g class="vessel">
          <path d=${outline} fill=${c.panel} stroke=${c.equipmentLine} stroke-width="2"/>
          ${vesselDetail(ctx, t.shape, t.x!, t.y!, t.width!, t.height!)}
          <text x=${t.x! + t.width! / 2} y=${t.y! - 14} font-size=${s.size.fontTag + 3} font-weight="600" fill=${c.text} text-anchor="middle">${t.id}</text>
        </g>`;
      }
      const li = inst.get(t.levelFrom!)!.params;
      const pv = this.val<number | null>(t.levelFrom!, "pv");
      const good = !this.stale && this.val(t.levelFrom!, "quality") === "good" && typeof pv === "number";
      const ih = t.height! - 4, x = t.x!, y = t.y!, w = t.width!;
      const frac = good ? Math.max(0, Math.min(1, (pv! - li.rangeLo!) / (li.rangeHi! - li.rangeLo!))) : 0;
      const pid = pidFor(t.levelFrom!);
      const sp = pid && !this.stale ? this.val<number>(pid.tag, "sp") : undefined;
      const sx = x + w - 6;
      const sy = sp !== undefined ? y + 2 + ih * (1 - (sp - li.rangeLo!) / (li.rangeHi! - li.rangeLo!)) : 0;
      return svg`<g class="vessel">
        <clipPath id=${`picot-v-${t.id}`}><path d=${vesselPath(t.shape, x + 2, y + 2, w - 4, ih)}/></clipPath>
        <path d=${outline} fill=${c.panel} stroke=${c.equipmentLine} stroke-width="2"/>
        ${good ? svg`<rect x=${x + 2} y=${y + 2 + ih * (1 - frac)} width=${w - 4} height=${ih * frac} fill=${c.liquid} clip-path=${`url(#picot-v-${t.id})`}/>`
          : svg`<rect x=${x + 2} y=${y + 2} width=${w - 4} height=${ih} fill="url(#picot-hatch)" opacity="0.35" clip-path=${`url(#picot-v-${t.id})`}/>`}
        ${vesselDetail(ctx, t.shape, x, y, w, t.height!)}
        ${limitMarksV(ctx, sx, y + 2, ih, li.rangeLo!, li.rangeHi!, withLiveLimits(li, (a) => this.val(t.levelFrom!, a)).alarms ?? {}, -1)}
        ${sp !== undefined ? svg`<polygon points="${sx - 2},${sy} ${sx - 14},${sy - 7} ${sx - 14},${sy + 7}" fill="none" stroke=${c.spMarker} stroke-width="2"/>
          <text x=${sx - 18} y=${sy + 4} font-size="10" fill=${c.text} text-anchor="end">SP</text>` : null}
        <text x=${x + w / 2} y=${y - 14} font-size=${s.size.fontTag + 3} font-weight="600" fill=${c.text} text-anchor="middle">${t.id}</text>
      </g>`;
    });

    const equipment = d.layout.map((l) => this.renderEquipment(ctx, l, inst.get(l.of ?? l.tag)!, pidFor));

    // ヘッダー（画面名、時刻、通信、警報件数）
    const alarms = this.stale ? [] : (this.val<AlarmEntry[]>("$system", "alarms") ?? []);
    const counts = { high: 0, medium: 0, low: 0 } as Record<string, number>;
    for (const a of alarms) {
      const cls = s.alarmClassFromPriority.find((r) => a.priority >= r.min && a.priority <= r.max)?.class;
      if (cls && cls in counts) counts[cls]++;
    }
    const hh = s.screen.header.height, bh = s.screen.alarmBanner.height;
    const header = svg`<g class="header">
      <rect x="0" y="0" width=${W} height=${hh} fill=${c.header}/>
      <text x="24" y="36" font-size="22" font-weight="700" fill=${c.text}>${d.title}</text>
      <text x="300" y="36" font-size="15" fill=${c.textSub}>${d.unit}　${d.level}</text>
      <text x="760" y="36" font-size="15" font-family="monospace" fill=${c.text}>${this.val("$system", "time") ?? ""}</text>
      ${this.stale
        ? svg`<rect x="980" y="12" width="210" height="32" fill=${c.panel} stroke=${c.text} stroke-width="2" stroke-dasharray="6 4"/>
             <text x="1085" y="34" font-size="15" font-weight="700" fill=${c.text} text-anchor="middle">⌁ 通信断</text>`
        : svg`<text x="1000" y="36" font-size="15" fill=${c.textSub}>通信 正常</text>`}
      ${this.val<string>("$system", "alarmJudge") === "node-red"
        ? svg`<text x="1000" y="54" font-size="12" fill=${c.textSub}><title>代行モード：既存の PLC の値を Node-RED が判定しています。Node-RED が止まると警報の判定も止まります</title>警報の判定：Node-RED</text>`
        : null}
      ${(["high", "medium", "low"] as const).map((cls, k) => svg`
        ${alarmMark(ctx, 1290 + k * 100, 28, { priority: { high: 9, medium: 6, low: 3 }[cls], acked: counts[cls] === 0 })}
        <text x=${1310 + k * 100} y="34" font-size="17" font-family="monospace" fill=${c.text}>${counts[cls]}</text>`)}
    </g>`;

    // 警報バナー（最新の未確認警報 1 行）
    const latest = alarms.filter((a) => !a.acked).sort((a, b) => b.time.localeCompare(a.time))[0];
    const banner = svg`<g class="banner">
      <rect x="0" y=${H - bh} width=${W} height=${bh} fill=${c.header}/>
      ${latest
        ? svg`${alarmMark(ctx, 30, H - bh / 2, latest)}
          <text x="58" y=${H - 16} font-size="16" fill=${c.text}><tspan font-family="monospace">${latest.time}</tspan>　<tspan font-weight="700">${latest.tag}</tspan>　${latest.text}　（${latest.kind}）${latest.by === "node-red" ? "　判定：Node-RED" : ""}</text>
          <g class="hit" role="button" tabindex="0" aria-label="警報を確認" @click=${() => this.ack(latest.tag)} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.ack(latest.tag)}>
            <rect x=${W - 130} y=${H - bh + 7} width="110" height="30" rx="3" fill=${c.equipmentLine}/>
            <text x=${W - 75} y=${H - bh + 27} font-size="14" fill="#fff" text-anchor="middle">警報確認</text></g>`
        : svg`<text x="24" y=${H - 16} font-size="15" fill=${c.textSub}>${this.stale ? "通信断のため警報を取得できません" : "未確認の警報はありません"}</text>`}
    </g>`;

    const fp = this.open ? this.renderFaceplate(inst.get(this.open)!, c) : null;
    const pins = this.showPins && this.annotations ? this.renderPins(c) : null;
    const pop = this.showPins && this.pinOpen ? this.renderPinPopover(W, H) : null;

    return html`<div class="wrap ${this.narrow ? "narrow" : ""}" style="--pin:${c.pin}"
      @keydown=${(e: KeyboardEvent) => e.key === "Escape" && (this.pinOpen ? (this.pinOpen = null) : (this.open = null))}>
      <svg viewBox="0 0 ${W} ${H}" font-family="'Noto Sans JP','Noto Sans CJK JP','Hiragino Sans',sans-serif" role="img" aria-label=${d.title}>
        <defs>
          <pattern id="picot-hatch" width="10" height="10" patternTransform="rotate(45)" patternUnits="userSpaceOnUse"><line x1="0" y1="0" x2="0" y2="10" stroke=${c.textSub} stroke-width="1.2"/></pattern>
          <linearGradient id="picot-half" x1="0" x2="0" y1="0" y2="1"><stop offset="0.5" stop-color=${c.deviceOff}/><stop offset="0.5" stop-color=${c.deviceOn}/></linearGradient>
        </defs>
        <rect width=${W} height=${H} fill=${c.background}/>
        ${lines}${taps}${tanks}${equipment}${header}${banner}${pins}
      </svg>
      ${pop}
      ${fp}
    </div>`;
  }

  private renderEquipment(ctx: DrawCtx, l: LayoutDef, i: InstanceDef, pidFor: (t: string) => InstanceDef | undefined) {
    const c = ctx.c, s = ctx.s, R = s.size.instrumentRadius, p = i.params, T = typo(s);
    const tag = i.tag;
    const al = worstAlarm(this.stale ? [] : this.val<AlarmEntry[]>(tag, "alarms"));
    const opeMark = this.stale ? "" : this.val<string>(tag, "opeMark");
    let body;
    if (l.symbol === "fieldInstrument" && i.template === "AnalogInput") {
      const bad = this.val(tag, "quality") === "bad";
      const pv = this.val<number | null>(tag, "pv") ?? null;
      const pid = pidFor(tag);
      const sp = pid && !this.stale ? (this.val<number>(pid.tag, "sp") ?? null) : null;
      body = svg`${bubble(ctx, l.x, l.y, tag, false)}
        ${valueText(ctx, l.x + R + 14, l.y - 6, pv, p.eu ?? "", p.rangeLo!, p.rangeHi!, bad)}
        ${analogBar(ctx, l.x + R + 14, l.y + 8, withLiveLimits(p, (a) => this.val(tag, a)), bad ? null : pv, sp, this.val<number[]>(tag, "history") ?? [])}`;
    } else if (l.symbol === "fieldInstrument") {
      const active = this.val<boolean>(tag, "active");
      body = svg`${bubble(ctx, l.x, l.y, tag, false)}
        ${this.stale ? svg`<text x=${l.x + R + 14} y=${l.y + 5} font-size=${T.unit + 2} fill=${c.textSub}>---- ⌁</text>`
          : active ? chip(ctx, l.x + R + 14, l.y + 2, String(p.activeText ?? "動作"), true)
          : svg`<text x=${l.x + R + 14} y=${l.y + 5} font-size=${T.unit + 2} fill=${c.textSub}>${p.normalText ?? "正常"}</text>`}`;
    } else if (l.symbol === "controllerInstrument") {
      const x0 = l.x + R + 14;
      const badPv = this.val(tag, "pvQuality") === "bad";
      const rows: [string, unknown, string, boolean][] = [["PV", this.val(tag, "pv"), p.eu ?? "", badPv], ["SP", this.val(tag, "sp"), p.eu ?? "", false], ["MV", this.val(tag, "mv"), "%", false]];
      const mode = this.val<string>(tag, "mode");
      body = svg`${bubble(ctx, l.x, l.y, tag, true)}
        ${rows.map(([lab, v, eu, bad], k) => svg`<text x=${x0} y=${l.y - 34 + k * 30} font-size=${T.unit} fill=${c.textSub}>${lab}</text>
          ${valueText(ctx, x0 + 100, l.y - 34 + k * 30, v, eu, lab === "MV" ? 0 : p.rangeLo!, lab === "MV" ? 100 : p.rangeHi!, bad, { size: k === 0 ? T.value : T.valueSub, end: true })}`)}
        ${chip(ctx, x0, l.y + 62, this.stale ? "----" : (mode ?? ""), !this.stale && mode !== "AUT")}`;
    } else if (l.symbol === "controlValve") {
      const mv = this.val<number>(tag, "mv");
      body = svg`${controlValve(ctx, l.x, l.y, l.body)}
        <text x=${l.x} y=${l.y + 38} font-size=${T.name} font-weight="700" fill=${c.text} text-anchor="middle">${l.tag}</text>
        <text x=${l.x + 30} y=${l.y - 22} font-size=${T.name} font-family=${T.mono} fill=${this.stale ? c.textSub : c.value}>${this.stale || mv === undefined ? "---- ⌁" : mv.toFixed(s.decimalsPercent)}<tspan font-size=${T.unit} fill=${c.textSub} font-family="inherit"> %</tspan></text>`;
    } else {
      const sym = l.symbol as RotatingKind | "onOffValve";
      const kind = sym === "onOffValve" ? "onOffValve" : "pump";
      const state = this.val<string>(tag, "state");
      const il = this.val<boolean>(tag, "interlock");
      const transit = state === "transit" && !this.stale;
      const stText = this.stale ? "---- ⌁" : stateText(kind, state, this.val<string>(tag, "target"));
      // 撹拌機は軸が下の槽に入るので、タグと状態を右に出す
      // 撹拌機は軸が下の槽に、三方弁は 3 つめの口が下に出るので、タグと状態を右に出す
      body = sym === "agitator" || l.body === "threeWay"
        ? svg`${discreteDevice(ctx, sym, l.x, l.y, state, l.body)}
          <text x=${l.x + 30} y=${l.y - 2} font-size=${T.name} font-weight="700" fill=${c.text}>${tag}</text>
          <text x=${l.x + 30} y=${l.y + 16} font-size=${T.unit} fill=${transit ? c.text : c.textSub}>${stText}</text>
          ${il && !this.stale ? chip(ctx, l.x + 30, l.y - 34, "IL", true) : null}`
        : svg`${discreteDevice(ctx, sym, l.x, l.y, state, l.body)}
        <text x=${l.x} y=${l.y + 50} font-size=${T.name} font-weight="700" fill=${c.text} text-anchor="middle">${tag}</text>
        <text x=${l.x} y=${l.y + 68} font-size=${T.unit} fill=${transit ? c.text : c.textSub} text-anchor="middle">${stText}</text>
        ${transit && this.val<number>(tag, "travel") != null ? deviceProgress(ctx, kind, l.x, l.y + 74, this.val<number>(tag, "travel"), this.val<number>(tag, "transitRemaining")) : null}
        ${il && !this.stale ? chip(ctx, l.x + 30, l.y - 34, "IL", true) : null}`;
    }
    const device = l.symbol !== "fieldInstrument" && l.symbol !== "controllerInstrument" && l.symbol !== "controlValve";
    const markAt = device ? [l.x - 40, l.y - 40] : [l.x - R - 6, l.y - R - 4];
    // クリック範囲（機器と値の表示を含む）。キーボードでも開ける
    const hit = l.symbol === "fieldInstrument" || l.symbol === "controllerInstrument" ? [l.x - R - 4, l.y - R - 4, R * 2 + 8 + 190, R * 2 + 8] : [l.x - 48, l.y - 46, 96, 144];
    return svg`<g class="hit" role="button" tabindex="0" data-tag=${tag} aria-label="${tag} ${i.description}"
        @click=${() => (this.open = tag)} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && (this.open = tag)}>
      <rect class="focus-ring" x=${hit[0]} y=${hit[1]} width=${hit[2]} height=${hit[3]} rx="8" fill="transparent" stroke="transparent" stroke-width="2"/>
      ${body}
      ${alarmMark(ctx, markAt[0], markAt[1], al)}
      ${opeMark ? chip(ctx, l.x - 50, l.y + (device ? 112 : R + 54), opeMark, false, true) : null}
    </g>`;
  }

  private renderFaceplate(i: InstanceDef, colors: Record<string, string>) {
    const s = this.settings, F = s.screen.faceplate, { width: W, height: H } = s.screen.canvas;
    const l = this.definition.layout.find((x) => x.tag === i.tag);
    // 開いた機器を隠さない：機器が右半分なら左端、左半分なら右端に開く
    const x = l && l.x > W / 2 ? s.screen.processArea.margin : W - F.width - s.screen.processArea.margin + 20;
    const style = `left:${(x / W) * 100}%;top:${(F.y / H) * 100}%;width:${(F.width / W) * 100}%;`;
    const ils = (this.definition.interlocks ?? []).filter((d) => d.actions.some((a) => a.tag === i.tag));
    return html`<picot-faceplate style=${style}
      .instance=${i} .definition=${this.definition} .settings=${this.settings} .colors=${colors}
      .source=${this.source} .role=${this.role} .stale=${this.stale}
      .values=${(attr: string, tag = i.tag) => this.val(tag, attr)}
      .interlocks=${ils.map((d) => ({ def: d, state: this.val<InterlockState>(d.id, "state") }))}
      .templateKind=${this.reg.has(i.template) ? this.reg.resolve(i.template).faceplate : "none"}
      .isPump=${this.reg.isA(i.template, "Pump")}
      .registry=${this.reg}
      @close=${() => (this.open = null)}></picot-faceplate>`;
  }

  /** 解説ピン（「?」）。サイトのデモ用の重ね表示で、HMI の画面そのものではないので色を使う */
  private renderPins(c: Record<string, string>) {
    const texts = new Map((this.annotations ?? []).map((a) => [a.id, a]));
    return (this.definition.annotations ?? [])
      .filter((a) => texts.has(a.topic) && a.x !== undefined && a.y !== undefined)
      .map((a) => {
        const t = texts.get(a.topic)!;
        const on = this.pinOpen === a.topic;
        const open = () => {
          this.pinOpen = on ? null : a.topic;
          if (!on) this.dispatchEvent(new CustomEvent("pin-open", { detail: { topic: a.topic }, bubbles: true, composed: true }));
        };
        return svg`<g class="pin-hit" role="button" tabindex="0" aria-label="解説：${t.title}" aria-expanded=${on ? "true" : "false"} data-topic=${a.topic}
            @click=${(e: Event) => (e.stopPropagation(), open())} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && open()}>
          <circle cx=${a.x} cy=${a.y} r="13" fill=${on ? c.pinText : c.pin} stroke=${c.pin} stroke-width="2"/>
          <text x=${a.x} y=${a.y! + 5} font-size="15" font-weight="700" fill=${on ? c.pin : c.pinText} text-anchor="middle">?</text>
        </g>`;
      });
  }

  private renderPinPopover(W: number, H: number) {
    const t = (this.annotations ?? []).find((a) => a.id === this.pinOpen);
    const a = (this.definition.annotations ?? []).find((x) => x.topic === this.pinOpen);
    if (!t || !a) return null;
    // ピンの右下に出す。右端・下端に近ければ反対側に出す
    const left = a.x! > W * 0.7 ? `calc(${(a.x! / W) * 100}% - min(320px, 92%) - 8px)` : `calc(${(a.x! / W) * 100}% + 16px)`;
    const top = a.y! > H * 0.6 ? `auto` : `calc(${(a.y! / H) * 100}% + 8px)`;
    const bottom = a.y! > H * 0.6 ? `calc(${(1 - a.y! / H) * 100}% + 8px)` : `auto`;
    return html`<div class="pop" role="dialog" aria-label=${t.title} style="left:${left};top:${top};bottom:${bottom}">
      <button aria-label="閉じる" @click=${() => (this.pinOpen = null)}>×</button>
      <h3>${t.title}</h3>
      <p>${t.pin}</p>
      <a href="#${t.id}" @click=${() => (this.pinOpen = null)}>詳しい解説を読む</a>
    </div>`;
  }

  private ack(tag: string): void {
    void this.source.write({ instance: tag, attribute: "ack" }, true, this.role);
  }
}

customElements.define("picot-hmi-screen", PicotHmiScreen);

declare global {
  interface HTMLElementTagNameMap {
    "picot-hmi-screen": PicotHmiScreen;
  }
}
