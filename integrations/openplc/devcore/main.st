(* PB_DevCore を OpenPLC v4 で動かす確認（ポンプの設定：FbCfg 1・FbTrack TRUE、StrokeT 2 s、監視 2 s）。
 * Modbus：%MW2 アンサー（運転中）、%MW3〜6 要求の口（Seq・Item・Value・Writer。Seq を最後に書く）
 * 出力：%MW0 State、%MW1 ALM、%MW7 Result、%MW8 Out、%MD0 Travel *)
PROGRAM Main
VAR
  p101 : PB_DevCore;
  cfg : PB_DevCore_Cfg := (FbCfg := 1, SafeState := 0, FaultAct := 0, FbTrack := TRUE, StatT := 1.0,
    MonTOn := 2.0, MonTOff := 2.0, StrokeT := 2.0, RunHours := 0, RunSecFrac := 0.0, Starts := 0);
  started : BOOL;
  StateOut AT %MW0 : INT;
  AlmOut AT %MW1 : WORD;
  Fb AT %MW2 : INT;
  Seq AT %MW3 : INT;
  Item AT %MW4 : INT;
  Val AT %MW5 : INT;
  Writer AT %MW6 : INT;
  ResOut AT %MW7 : INT;
  OutDo AT %MW8 : INT;
  TravelOut AT %MD0 : REAL;
END_VAR
p101(FbOn := Fb <> 0, dt := 0.1, Init := NOT started, ReqSeq := Seq, ReqItem := Item, ReqValue := INT_TO_REAL(Val),
  ReqWriter := Writer, Cfg := cfg);
started := TRUE;
StateOut := p101.State;
AlmOut := p101.ALM;
ResOut := p101.Result;
OutDo := BOOL_TO_INT(p101.Out);
TravelOut := p101.Travel;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
