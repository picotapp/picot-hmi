(* PB_BinMon を OpenPLC v4 で動かす確認。LSHH-101 と同じ NC 接点・ON 遅延 1 s・OFF 遅延 0.5 s。
 * %MW2 に Modbus で接点（0 開・1 閉）を書くと、STS・ALM・Active・DIAG が出る *)
PROGRAM Main
VAR
  ls : PB_BinMon;
  cfg : PB_BinMon_Cfg := (Invert := TRUE, OnDelay := 1.0, OffDelay := 0.5, Inh := 0, FailMode := 0, SimValue := FALSE);
  started : BOOL;
  StsOut AT %MW0 : WORD;
  AlmOut AT %MW1 : WORD;
  Contact AT %MW2 : INT;
  ActOut AT %MW3 : INT;
  DiagOut AT %MW4 : WORD;
END_VAR
ls(In := Contact <> 0, ChFault := FALSE, dt := 0.1, Init := NOT started, Cfg := cfg);
started := TRUE;
StsOut := ls.STS;
AlmOut := ls.ALM;
ActOut := BOOL_TO_INT(ls.Active);
DiagOut := ls.DIAG;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
