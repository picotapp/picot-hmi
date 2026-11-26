(* 受付箱（PB_ReqDispatch）に PB_Pid（口 1）と PB_Intlk（口 2）をつないで OpenPLC v4 で動かす確認。
 * Modbus：受付箱 %MW10 Tag・%MW11 Item・%MW12 Writer・%MD0 Value（REAL）・%MW13 Seq（最後に書く）
 * 返事 %MW14 Ack・%MW15 Result、%MW0 Alive、%MW16 IL の Trip、%MW17 原因 1（Modbus で書く）、%MD1 LIC の SP *)
PROGRAM Main
VAR
  disp : PB_ReqDispatch;
  dcfg : PB_ReqDispatch_Cfg := (NumPorts := 2, TimeOut := 1.0);
  ports : ARRAY[1..64] OF PB_ReqPort;
  lic : PB_Pid;
  lcfg : PB_Pid_Cfg := (Action := 0, Alg := 0, EuLo := 0.0, EuHi := 100.0, PB := 100.0, TI := 20.0, TD := 0.0,
    MvLo := 0.0, MvHi := 100.0, TrkEndMan := FALSE, SP := 50.0, MV := 30.0, Mode := 0);
  il : PB_Intlk;
  icfg : PB_Intlk_Cfg := (ResetMode := 0, ResetBy := 1, FoEn := TRUE, Delay := [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
  started : BOOL;
  AliveOut AT %MW0 : INT;
  Tag AT %MW10 : INT;
  Item AT %MW11 : INT;
  Writer AT %MW12 : INT;
  Seq AT %MW13 : INT;
  AckOut AT %MW14 : INT;
  ResOut AT %MW15 : INT;
  TripOut AT %MW16 : INT;
  Cause1 AT %MW17 : INT;
  Value AT %MD0 : REAL;
  SpOut AT %MD1 : REAL;
END_VAR
disp(BoxSeq := Seq, BoxTag := Tag, BoxItem := Item, BoxValue := Value, BoxWriter := Writer, dt := 0.1,
  Init := NOT started, Cfg := dcfg, Ports := ports);
lic(PV := 50.0, dt := 0.1, Init := NOT started, ReqSeq := ports[1].Seq, ReqItem := ports[1].Item,
  ReqValue := ports[1].Value, ReqWriter := ports[1].Writer, Cfg := lcfg);
ports[1].AckSeq := lic.AckSeq;
ports[1].Result := lic.Result;
il(In1 := Cause1 <> 0, dt := 0.1, Init := NOT started, ReqSeq := ports[2].Seq, ReqItem := ports[2].Item,
  ReqValue := ports[2].Value, ReqWriter := ports[2].Writer, Cfg := icfg);
ports[2].AckSeq := il.AckSeq;
ports[2].Result := il.Result;
started := TRUE;
AliveOut := disp.Alive;
AckOut := disp.BoxAck;
ResOut := disp.BoxResult;
TripOut := BOOL_TO_INT(il.Trip);
SpOut := lic.SP;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
