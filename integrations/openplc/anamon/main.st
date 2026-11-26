(* PB_AnaMon を OpenPLC v4 で動かす確認。%MW2 に Modbus で生値（カウント）を書くと、PV・STS・ALM が出る *)
PROGRAM Main
VAR
  am : PB_AnaMon;
  cfg : PB_AnaMon_Cfg := (InType := 0, RawLo := 0.0, RawHi := 32000.0, EuLo := 0.0, EuHi := 100.0,
    FilterT := 0.0, LimHH := 90.0, LimH := 80.0, LimL := 20.0, LimLL := 10.0, Hys := 1.0, Inh := 0,
    FailMode := 0, FailLo := 3.6, OorLo := 3.8, OorHi := 20.5, FailHi := 21.0, SimValue := 0.0, FailDelay := 0.0);
  started : BOOL;
  StsOut AT %MW0 : WORD;
  AlmOut AT %MW1 : WORD;
  RawIn AT %MW2 : INT;
  PvOut AT %MD0 : REAL;
END_VAR
am(In := INT_TO_REAL(RawIn), ChFault := FALSE, dt := 0.1, Init := NOT started, Cfg := cfg);
started := TRUE;
PvOut := am.PV;
StsOut := am.STS;
AlmOut := am.ALM;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
