(*
 * タンクの模擬（プラント側）。タンクのデモ（tank_demo.st）と既存システム風の PLC（../legacy）が使う。
 * シミュレーター（picot-hmi/src/sim/tankSimulator.ts）と同じ式・同じ初期値。実機では外して AI・DI・DO のユニットをつなぐ。
 *)

(* ---- 模擬 A「流れ」：液面・温度・圧力と、AI のカウント値・LSHH の接点（シミュレーターの step の前半と rawOf・pressure） ---- *)
FUNCTION_BLOCK TankFlow
VAR_INPUT
  dt : REAL;
  Init : BOOL;
  PumpOn : BOOL;     (* ポンプが運転（位置が端） *)
  ValveOn : BOOL;    (* 遮断弁が全開 *)
  Mv : REAL;         (* 払い出し調節弁への指令開度 %（LV-101 の OutPct） *)
  Stuck : BOOL;      (* デモ：払い出し調節弁の固着（位置が動かない） *)
  Heat : BOOL;       (* デモ：加熱 *)
  LtFault : BOOL;    (* デモ：LT-101 の計器故障（下側のバーンアウト 3.2 mA） *)
  Elapsed : REAL;    (* 起動からの秒（圧力の揺れ） *)
  Phase0 : REAL;     (* 圧力の揺れの位相（シミュレーターの時計に合わせる。実機・OpenPLC では 0） *)
  LtLo : REAL;       (* 伝送器のレンジ（カウント値の計算に使う。設定の EuLo・EuHi） *)
  LtHi : REAL;
  TtLo : REAL;
  TtHi : REAL;
  PtLo : REAL;
  PtHi : REAL;
END_VAR
VAR_OUTPUT
  Level : REAL;      (* % *)
  Temp : REAL;       (* ℃ *)
  Press : REAL;      (* MPa *)
  LsFloat : BOOL;    (* LSHH-101 のフロートが上がっている *)
  RawLT : REAL;      (* AI ユニットのカウント値（4〜20 mA → 0〜32000） *)
  RawTT : REAL;
  RawPT : REAL;
  ValvePos : REAL;   (* 払い出し調節弁の実際の開度 %（ポジショナーの開度信号）。指令を毎秒 10 % で追う *)
END_VAR
VAR
  kOut : REAL;
  qin : REAL;
  qout : REAL;
  lvM : REAL;
  target : REAL;
END_VAR
IF Init THEN
  Level := 49.6;
  Temp := 35.2;
  LsFloat := FALSE;
  ValvePos := 44.6;
END_IF;
(* 払い出し調節弁の位置：指令を毎秒 10 % で追う。固着のあいだは動かない *)
IF NOT Stuck THEN
  ValvePos := ValvePos + LIMIT(-10.0 * dt, Mv - ValvePos, 10.0 * dt);
END_IF;
(* 払い出し：K × 開度 × √液面[m]。開度 45 %・液面 2.5 m で 30 m3/h *)
(* C-8：√ の中は 2.5 と 0 以上に切った液面 *)
kOut := 30.0 / (0.45 * SQRT(2.5));
qin := 0.0;
IF PumpOn AND ValveOn THEN
  qin := 30.0;
END_IF;
lvM := (Level / 100.0) * 5.0;
qout := kOut * (ValvePos / 100.0) * SQRT(MAX(lvM, 0.0));  (* C-8：0 以上に切った *)
(* 液面 dh/dt =（受入 − 払出）/ 断面積 8 m2、高さ 5 m で % に *)
Level := MIN(100.0, MAX(0.0, Level + (((((qin - qout) / 3600.0) * dt) / 8.0) / 5.0) * 100.0));
(* 温度：一次遅れ 120 s *)
IF Heat THEN target := 66.0; ELSE target := 35.2; END_IF;
Temp := Temp + (target - Temp) * (dt / 120.0);
(* 液面スイッチのフロート：92 % で上がり 91 % 未満で戻る *)
IF (NOT LsFloat) AND (Level >= 92.0) THEN LsFloat := TRUE; END_IF;
IF LsFloat AND (Level < 91.0) THEN LsFloat := FALSE; END_IF;
(* 圧力 *)
IF NOT PumpOn THEN
  Press := 0.02;
ELSIF ValveOn THEN
  Press := 0.46 + SIN(Phase0 + Elapsed / 7.0) * 0.004;
ELSE
  Press := 0.78 + SIN(Phase0 + Elapsed / 7.0) * 0.004;
END_IF;
(* AI のカウント値 *)
(* C-8：レンジは伝送器ブロックの設定（設定異常でなければ Lo < Hi）。デモの値は 0〜100・0〜1 *)
IF LtFault THEN
  RawLT := ((3.2 - 4.0) / 16.0) * 32000.0;
ELSE
  RawLT := ((Level - LtLo) / (LtHi - LtLo)) * 32000.0;  (* C-8：同上 *)
END_IF;
RawTT := ((Temp - TtLo) / (TtHi - TtLo)) * 32000.0;    (* C-8：同上 *)
RawPT := ((Press - PtLo) / (PtHi - PtLo)) * 32000.0;   (* C-8：同上 *)
END_FUNCTION_BLOCK

(* ---- 模擬 B「機器の動き」：DO に向かってストローク時間で動き、端に着いたらアンサーバック ---- *)
FUNCTION_BLOCK DevMotion
VAR_INPUT
  dt : REAL;
  Init : BOOL;
  Out : BOOL;
  StrokeS : REAL;
END_VAR
VAR_OUTPUT
  X : REAL;          (* 0 停止・閉 〜 1 運転・開 *)
  FbOn : BOOL;
  FbOff : BOOL;
END_VAR
VAR
  goal : REAL;
  stp : REAL;
END_VAR
IF Init THEN
  X := 1.0;                                     (* デモは運転・開から *)
ELSE
  IF Out THEN goal := 1.0; ELSE goal := 0.0; END_IF;
  IF StrokeS > 0.0 THEN
    stp := dt / StrokeS;                        (* C-8：StrokeS > 0 のときだけ *)
  ELSE
    stp := 1.0;
  END_IF;
  IF goal > X THEN
    X := MIN(1.0, X + stp);
  ELSIF goal < X THEN
    X := MAX(0.0, X - stp);
  END_IF;
  IF ABS(X - goal) < 0.000001 THEN
    X := goal;
  END_IF;
END_IF;
FbOn := X >= 1.0;
FbOff := X <= 0.0;
END_FUNCTION_BLOCK
