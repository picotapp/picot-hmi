(* PB_Intlk を OpenPLC v4 で動かす確認。原因 1 の遅延 1 s、手動リセット（運転員）。
 * Modbus：%MW2 原因 1、%MW3〜6 要求の口（Seq・Item・Value・Writer。Seq を最後に書く）
 * 出力：%MW0 Trip、%MW1 Cause、%MW7 Mem、%MW8 FirstNo、%MW9 Result、%MW10 ResetReady、%MD0 FirstTime、%MD1 Now *)
PROGRAM Main
VAR
  il : PB_Intlk;
  cfg : PB_Intlk_Cfg := (ResetMode := 0, ResetBy := 1, FoEn := TRUE, Delay := [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
  started : BOOL;
  ticks : UDINT;
  TripOut AT %MW0 : INT;
  CauseOut AT %MW1 : WORD;
  C1 AT %MW2 : INT;
  Seq AT %MW3 : INT;
  Item AT %MW4 : INT;
  Val AT %MW5 : INT;
  Writer AT %MW6 : INT;
  MemOut AT %MW7 : WORD;
  FirstNoOut AT %MW8 : INT;
  ResOut AT %MW9 : INT;
  ReadyOut AT %MW10 : INT;
  FirstTimeOut AT %MD0 : UDINT;
  NowOut AT %MD1 : UDINT;
END_VAR
ticks := ticks + 1;                             (* 100 ms ごと。秒は ticks / 10 *)
il(In1 := C1 <> 0, Now := ticks / 10, dt := 0.1, Init := NOT started, ReqSeq := Seq, ReqItem := Item,
  ReqValue := INT_TO_REAL(Val), ReqWriter := Writer, Cfg := cfg);
started := TRUE;
TripOut := BOOL_TO_INT(il.Trip);
CauseOut := il.Cause;
MemOut := il.Mem;
FirstNoOut := il.FirstNo;
ResOut := il.Result;
ReadyOut := BOOL_TO_INT(il.ResetReady);
FirstTimeOut := il.FirstTime;
NowOut := ticks / 10;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
