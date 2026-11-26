(*
 * 既存システム風の PLC（HMI 06 の 12.1。代行モードの試験）。PICOT Blocks を使わない、よくある作り。
 *   - 自前の PID（速度形、MAN/AUT だけ）、ポンプ・弁は指令とアンサーのビットだけ、インターロックは LSHH で止めて保持・リセットで解除
 *   - 警報のビット・品質・受付箱・生存カウンター・運転時間・ファーストアウトは無い
 *   - PV は整数 ×10（PT は ×1000）、REAL は下位ワードが先（conf/modbus_slave.json）
 * 模擬は plant.st（タンクのデモと同じ）。
 *
 * Modbus（保持レジスタ。OpenPLC では PLC から %IW に書けないので、PV も %QW に置く）：
 *   0 LT-101 PV×10   1 TT-101 PV×10   2 PT-101 PV×1000
 *   3 状態ビット（bit0 LSHH-101 動作・1 P-101 運転・2 XV-101 開・3 XV-101 閉・4 IL-101 トリップ）
 *   10 LIC-101 モード（0 MAN・1 AUT）  11 P-101 運転指令（1 運転・0 停止）  12 XV-101 開指令  13 IL-101 リセット（1 で解除、PLC が 0 に戻す）
 *   20 デモの筋書き（bit0 加熱・bit1 LT-101 の故障）  21 デモの速さ（1〜10 倍）
 *   2048〜（REAL、2 ワードずつ）SP・MV・PB・TI・TD
 *)
PROGRAM Main
VAR
  pvLT AT %QW0 : INT;
  pvTT AT %QW1 : INT;
  pvPT AT %QW2 : INT;
  bits AT %QW3 : WORD;
  mode AT %QW10 : INT;
  cmdP AT %QW11 : INT;
  cmdV AT %QW12 : INT;
  rst AT %QW13 : INT;
  scen AT %QW20 : WORD;
  spdReg AT %QW21 : INT;
  sp AT %MD0 : REAL;
  mv AT %MD1 : REAL;
  pb AT %MD2 : REAL;
  ti AT %MD3 : REAL;
  td AT %MD4 : REAL;

  flow : TankFlow;
  motP : DevMotion;
  motV : DevMotion;
  started : BOOL;
  ini : BOOL;
  dt : REAL;
  secs : REAL;
  pv : REAL;
  err : REAL;
  errPrev : REAL;
  trip : BOOL;
  tripPrev : BOOL;
  outP : BOOL;
  outV : BOOL;
END_VAR

ini := NOT started;
IF ini THEN
  (* 電源投入：運転・開・AUT から始める（タンクのデモと同じ） *)
  sp := 50.0; mv := 44.6; pb := 120.0; ti := 300.0; td := 0.0;
  mode := 1; cmdP := 1; cmdV := 1; rst := 0;
END_IF;
dt := 0.1 * INT_TO_REAL(LIMIT(1, spdReg, 10));
secs := secs + dt;

(* 模擬：前のスキャンの機器の位置で流れを計算 *)
flow(dt := dt, Init := ini, PumpOn := motP.X >= 1.0, ValveOn := motV.X >= 1.0, Mv := mv,
  Heat := (scen AND 16#0001) <> 0, LtFault := (scen AND 16#0002) <> 0, Elapsed := secs, Phase0 := 0.0,
  LtLo := 0.0, LtHi := 100.0, TtLo := 0.0, TtHi := 100.0, PtLo := 0.0, PtHi := 1.0);

(* PV：故障のときは 3.2 mA を % にした値（−5 %）がそのまま出る（既存の PLC は故障を判定しない） *)
IF (scen AND 16#0002) <> 0 THEN
  pv := -5.0;
ELSE
  pv := flow.Level;
END_IF;
pvLT := REAL_TO_INT(pv * 10.0);
pvTT := REAL_TO_INT(flow.Temp * 10.0);
pvPT := REAL_TO_INT(flow.Press * 1000.0);

(* PID（正動作・速度形）。MAN のときは MV をそのまま *)
err := pv - sp;
IF (mode = 1) AND (pb > 0.0) AND (ti > 0.0) THEN
  mv := mv + (100.0 / pb) * ((err - errPrev) + err * dt / ti);  (* C-8：pb・ti > 0 のときだけ *)
  mv := LIMIT(0.0, mv, 100.0);
END_IF;
errPrev := err;

(* インターロック：LSHH で止めて保持。止めたら指令も 0 にする（リセット後に勝手に動かさない） *)
IF flow.LsFloat THEN trip := TRUE; END_IF;
IF trip AND NOT tripPrev THEN
  cmdP := 0;
  cmdV := 0;
END_IF;
IF rst <> 0 THEN
  IF NOT flow.LsFloat THEN trip := FALSE; END_IF;
  rst := 0;
END_IF;
tripPrev := trip;
outP := (cmdP <> 0) AND NOT trip;
outV := (cmdV <> 0) AND NOT trip;

motP(dt := dt, Init := ini, Out := outP, StrokeS := 2.0);
motV(dt := dt, Init := ini, Out := outV, StrokeS := 6.0);

bits := BOOL_TO_WORD(flow.LsFloat) OR SHL(BOOL_TO_WORD(motP.FbOn), 1) OR SHL(BOOL_TO_WORD(motV.FbOn), 2)
  OR SHL(BOOL_TO_WORD(motV.FbOff), 3) OR SHL(BOOL_TO_WORD(trip), 4);
started := TRUE;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
