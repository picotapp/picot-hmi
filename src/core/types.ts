/**
 * PICOT HMI の中核の型。
 * 仕様：spec/01_基本設計.md（オブジェクトモデル・データ源アダプター）
 */

/** 属性を書き込む人（基本設計 O-3、Blocks の D-3 と同じ区分） */
export type Writer = "block" | "operator" | "engineer" | "program";

export interface AttrDef {
  name: string;
  type: "number" | "string" | "boolean" | "enum" | "object";
  writer: Writer;
  /** enum のときの値 */
  values?: readonly string[];
}

/** テンプレート（機器の種類）。親を指定すると属性を引き継ぐ（O-1） */
export interface TemplateDef {
  name: string;
  parent?: string;
  attributes: AttrDef[];
  /** フェースプレートの種類 */
  faceplate?: "pid" | "device" | "none";
}

export interface AttrRef {
  instance: string;
  attribute: string;
}

/** データ源から届く値。stale は通信の健全性で、プロセスの品質（quality 属性）とは別（DS-1） */
export interface AttrValue {
  value: unknown;
  timestamp: number;
  stale: boolean;
}

export type WriteResult = { ok: true } | { ok: false; reason: string };

export type SourceStatus = "connected" | "connecting" | "disconnected";

/**
 * データ源アダプター。シミュレーターと Node-RED が同じ受け口を実装する。
 * write は「要求」。採用するかはデータ源（PLC 側）が決め、結果は subscribe で返る（H-4）。
 */
export interface DataSource {
  subscribe(ref: AttrRef, onValue: (v: AttrValue) => void): () => void;
  write(ref: AttrRef, value: unknown, as: Writer): Promise<WriteResult>;
  readonly status: SourceStatus;
  onStatus(cb: (s: SourceStatus) => void): () => void;
  /**
   * 操作前の予測（任意。外の分野の「実行前に結果を見せる」作法）。
   * 「この値に変えたらどうなるか」を返す。模型（シミュレーター）を持つデータ源だけが実装する。
   * 実機の Node-RED では、模型が無ければ実装しない（画面は予測欄を出さない）。
   */
  predict?(ref: AttrRef, value: unknown): Promise<Prediction | null>;
  /**
   * この属性に書けるか（任意）。false の属性は、画面に操作ボタンを出さない（代行モードの許可リスト：LG-4）。
   * 実装しないデータ源は、テンプレートの書き手の区分どおり（今までどおり全部出す）。
   */
  canWrite?(ref: AttrRef): boolean;
}

/** 予測の結果。interval 秒ごとの値。current は変更しない場合、proposed は変更した場合 */
export interface Prediction {
  interval: number;
  current: { pv: number[]; mv: number[] };
  proposed: { pv: number[]; mv: number[] };
}

/** 設定値・パラメーターの変更履歴（操作そのものの記録は SOE の役割で、ここには残さない） */
/** 変更した人の区分。external は画面以外（書き込みツール・PLC のプログラム・既存の HMI など。HMI 07 の 1.3） */
export type ChangeBy = Writer | "external";

export interface ChangeEntry {
  time: string;
  attr: string;
  from: number;
  to: number;
  by: ChangeBy;
}

// ---------- 画面定義 JSON（02_画面定義例_タンク液面制御.json と同じ形） ----------

export interface AlarmLimit {
  limit: number;
  priority: number;
}

export interface InstanceDef {
  tag: string;
  template: string;
  description: string;
  params: Record<string, unknown> & {
    eu?: string;
    rangeLo?: number;
    rangeHi?: number;
    hysteresis?: number;
    alarms?: Partial<Record<"hh" | "h" | "l" | "ll", AlarmLimit>>;
    pvSource?: string;
    outputValve?: string;
  };
}

export interface LayoutDef {
  tag: string;
  symbol: "pump" | "compressor" | "blower" | "agitator" | "onOffValve" | "fieldInstrument" | "controllerInstrument" | "controlValve";
  /** 弁の本体の形（onOffValve・controlValve）。既定は gate（仕切弁形） */
  body?: "gate" | "ball" | "butterfly" | "threeWay";
  x: number;
  y: number;
  tap?: [number, number];
  /** 調節弁のように、別のインスタンスの属性を表示するシンボル */
  of?: string;
}

export type PointRef = string | { x: number; y: number };

export interface StaticDef {
  id: string;
  type: "vessel" | "pipe" | "signal";
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  levelFrom?: string;
  /** 容器の形（vessel）。既定は tank（縦型） */
  shape?: "tank" | "drum" | "column" | "heatExchanger";
  ports?: Record<string, [number, number]>;
  from?: PointRef;
  to?: PointRef;
  via?: [number, number][];
  label?: string;
  /** 流れの向きの矢印を出す（pipe） */
  arrow?: boolean;
  /** ライン番号（P&ID の Line No.。pipe の線に沿って小さく出す） */
  lineNo?: string;
  /** 始点・終点がほかの配管の上にある（ヘッダー・分岐）。その配管の id。座標 from・to はその配管の上の点 */
  joinFrom?: string;
  joinTo?: string;
}

export interface InterlockDef {
  id: string;
  description: string;
  /** delay：原因が続いてからトリップまでの秒数（C&E表の遅延[s]。0 は省略可） */
  causes: { tag: string; condition: string; text: string; delay?: number }[];
  actions: { tag: string; action: "close" | "open" | "stop" | "start" }[];
  reset: { mode: "manual" | "auto"; by: Writer; text: string };
  firstOut: boolean;
  source?: string;
}

/** 解説ピンの文章（spec/annotations.ja.json。元データは spec/06_ISA101解説.md） */
export interface AnnotationText {
  no: number;
  id: string;
  title: string;
  pin: string;
  body: string;
  source: string;
}

export interface ScreenDef {
  id: string;
  title: string;
  unit: string;
  level: string;
  canvas: { width: number; height: number };
  instances: InstanceDef[];
  interlocks?: InterlockDef[];
  layout: LayoutDef[];
  statics: StaticDef[];
  annotations?: { id: string; x?: number; y?: number; target?: string; topic: string }[];
}

/** 警報（PLC 側が判定し、画面は表示だけ。H-1） */
export interface AlarmEntry {
  tag: string;
  kind: string;
  priority: number;
  acked: boolean;
  time: string;
  text: string;
  /** 誰が判定したか。"node-red" は代行モード（既存の PLC の値を Node-RED が判定：LG-6）。無ければ PLC */
  by?: "plc" | "node-red";
}

/** インターロックの状態（PLC 側の要件 IL-P1、IL-P2） */
export interface InterlockState {
  active: boolean;
  causes: Record<string, boolean>;
  firstOut: string | null;
  firstOutTime: string | null;
  resetReady: boolean;
}
