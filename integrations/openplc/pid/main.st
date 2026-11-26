(* PB_Pid を OpenPLC v4 で動かす確認。PLC の中の一次遅れのプロセス（時定数 2 s、PV = MV に近づく）とループを閉じる。
 * Modbus：%MW3〜6 要求の口（Seq・Item・Value・Writer。Seq を最後に書く）
 * 出力：%MW0 MODE、%MW7 Result、%MD0 PV、%MD1 MV、%MD2 SP *)
PROGRAM Main
VAR
  lic : PB_Pid;
  cfg : PB_Pid_Cfg := (Action := 0, Alg := 0, EuLo := 0.0, EuHi := 100.0, PB := 100.0, TI := 5.0, TD := 0.0,
    MvLo := 0.0, MvHi := 100.0, TrkEndMan := FALSE, SP := 50.0, MV := 50.0, Mode := 0);
  started : BOOL;
  pv : REAL := 50.0;
  ModeOut AT %MW0 : WORD;
  Seq AT %MW3 : INT;
  Item AT %MW4 : INT;
  Val AT %MW5 : INT;
  Writer AT %MW6 : INT;
  ResOut AT %MW7 : INT;
  PvOut AT %MD0 : REAL;
  MvOut AT %MD1 : REAL;
  SpOut AT %MD2 : REAL;
END_VAR
lic(PV := pv, dt := 0.1, Init := NOT started, ReqSeq := Seq, ReqItem := Item, ReqValue := INT_TO_REAL(Val),
  ReqWriter := Writer, Cfg := cfg);
started := TRUE;
pv := pv + (lic.MV - pv) * 0.1 / 2.0;          (* プロセス：一次遅れ 2 s *)
ModeOut := lic.MODE;
ResOut := lic.Result;
PvOut := pv;
MvOut := lic.MV;
SpOut := lic.SP;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
