(*
 * タンク液面制御のデモを ST で（HMI 06 の 10 章）。PICOT Blocks の 7 種で組む。
 * シミュレーター（picot-hmi/src/sim/tankSimulator.ts）と同じ式・同じ順番・同じ初期値。
 *
 *   模擬 A「流れ」（TankFlow）→ 制御（受付箱 → LSHH → LT・TT・PT → LIC → LV-101 → IL-101 → P-101・XV-101）→ 模擬 B「機器の動き」（DevMotion）→ 写し
 *
 * 実機では、模擬 A・B を外して AI・DI・DO のユニットをつなぐ。
 * 使うもの：Blocks の 30_FB本体_ST/*.st、plant.st（模擬 A・B）
 *)


(* ---- タンクのデモ：模擬と制御をまとめた FB。番地の像 W・R・D を出す ---- *)
FUNCTION_BLOCK TankDemo
VAR_INPUT
  dt : REAL;
  Init : BOOL;
  Now0 : UDINT;      (* 起動したときの時刻（秒）。インターロックのファーストアウトの時刻に使う *)
  NowReal : UDINT;   (* 今の時刻（秒）。0 でなければ Now0＋経過秒の代わりに使う（OpenPLC で速さを変えても時刻は実時間のまま） *)
  Phase0 : REAL;
  Heat : BOOL;
  LtFault : BOOL;
  ValveStuck : BOOL; (* デモ：LV-101 の固着 *)
  BoxSeq : INT;      (* 受付箱（Node-RED が書く） *)
  BoxTag : INT;
  BoxItem : INT;
  BoxValue : REAL;
  BoxWriter : INT;
END_VAR
VAR_OUTPUT
  Started : BOOL;    (* 起動の手順（機器を運転・開に、LIC を AUT に）が終わった *)
  Level : REAL;
  Temp : REAL;
  Press : REAL;
  BoxAck : INT;
  BoxResult : INT;
  W : ARRAY[0..1023] OF WORD;   (* %MW の像 *)
  R : ARRAY[0..511] OF REAL;    (* %MD の像（REAL のところ） *)
  D : ARRAY[0..511] OF DINT;    (* %MD の像（DINT のところ） *)
END_VAR
VAR
  flow : TankFlow;
  mP : DevMotion;
  mV : DevMotion;
  disp : PB_ReqDispatch;
  dispCfg : PB_ReqDispatch_Cfg;
  ports : ARRAY[1..64] OF PB_ReqPort;
  p101 : PB_DevCore;
  p101Cfg : PB_DevCore_Cfg;
  xv101 : PB_DevCore;
  xv101Cfg : PB_DevCore_Cfg;
  lt101 : PB_AnaMon;
  lt101Cfg : PB_AnaMon_Cfg;
  tt101 : PB_AnaMon;
  tt101Cfg : PB_AnaMon_Cfg;
  pt101 : PB_AnaMon;
  pt101Cfg : PB_AnaMon_Cfg;
  lshh101 : PB_BinMon;
  lshh101Cfg : PB_BinMon_Cfg;
  lic101 : PB_Pid;
  lic101Cfg : PB_Pid_Cfg;
  lv101 : PB_AnaOut;
  lv101Cfg : PB_AnaOut_Cfg;
  il101 : PB_Intlk;
  il101Cfg : PB_Intlk_Cfg;
  loaded : BOOL;     (* 設定を入れた（電源を入れて最初の 1 回。保持する値なので Init では入れ直さない） *)
  ini : BOOL;
  startStep : INT;        (* 起動の手順：1〜3 受付箱に 1 件ずつ、4 終わり *)
  dtx : REAL;
  secs : DINT;       (* 起動からの秒 *)
  nowS : UDINT;      (* インターロックに渡す時刻 *)
  secFrac : REAL;
  lsContact : BOOL;  (* LSHH-101 の接点（NC：フロートが上がると開） *)
  bSeq : INT;
  bTag : INT;
  bItem : INT;
  bValue : REAL;
  bWriter : INT;
  dispInit : BOOL;
  k : INT;
END_VAR

(* ---- 設定（画面定義・シミュレーターと同じ値）。電源を入れて最初の 1 回だけ ---- *)
IF NOT loaded THEN
  loaded := TRUE;
  dispCfg.NumPorts := 64; dispCfg.TimeOut := 1.0;
  (* ポンプ：運転中のアンサーだけ、現場で起動したら合わせる。弁：開・閉の両方、失敗で閉（Blocks DevCore 13 章 7） *)
  p101Cfg.FbCfg := 1; p101Cfg.SafeState := 0; p101Cfg.FaultAct := 0; p101Cfg.FbTrack := TRUE; p101Cfg.StatT := 1.0;
  p101Cfg.MonTOn := 10.0; p101Cfg.MonTOff := 10.0; p101Cfg.StrokeT := 2.0; p101Cfg.RunHours := 12840; p101Cfg.RunSecFrac := 0.0; p101Cfg.Starts := 431;
  xv101Cfg.FbCfg := 3; xv101Cfg.SafeState := 0; xv101Cfg.FaultAct := 1; xv101Cfg.FbTrack := FALSE; xv101Cfg.StatT := 1.0;
  xv101Cfg.MonTOn := 10.0; xv101Cfg.MonTOff := 10.0; xv101Cfg.StrokeT := 6.0; xv101Cfg.RunHours := 9310; xv101Cfg.RunSecFrac := 0.0; xv101Cfg.Starts := 126;
  (* 伝送器：4〜20 mA → 0〜32000。画面定義に無い段は無効（Inh） *)
  lt101Cfg.InType := 0; lt101Cfg.RawLo := 0.0; lt101Cfg.RawHi := 32000.0; lt101Cfg.EuLo := 0.0; lt101Cfg.EuHi := 100.0; lt101Cfg.FilterT := 0.0;
  lt101Cfg.LimHH := 90.0; lt101Cfg.LimH := 80.0; lt101Cfg.LimL := 20.0; lt101Cfg.LimLL := 10.0; lt101Cfg.Hys := 1.0; lt101Cfg.Inh := 0;
  lt101Cfg.FailMode := 0; lt101Cfg.FailLo := 3.6; lt101Cfg.OorLo := 3.8; lt101Cfg.OorHi := 20.5; lt101Cfg.FailHi := 21.0; lt101Cfg.SimValue := 0.0; lt101Cfg.FailDelay := 0.0;
  tt101Cfg := lt101Cfg;
  tt101Cfg.LimHH := 70.0; tt101Cfg.LimH := 60.0; tt101Cfg.LimL := 0.0; tt101Cfg.LimLL := 0.0; tt101Cfg.Inh := 16#000C;
  pt101Cfg := lt101Cfg;
  pt101Cfg.EuHi := 1.0; pt101Cfg.LimHH := 100.0; pt101Cfg.LimH := 100.0; pt101Cfg.LimL := 0.1; pt101Cfg.LimLL := 0.0; pt101Cfg.Hys := 0.01; pt101Cfg.Inh := 16#000B;
  (* LSHH-101：フェイルセーフの NC なので Invert、ON 遅延 1 s *)
  lshh101Cfg.Invert := TRUE; lshh101Cfg.OnDelay := 1.0; lshh101Cfg.OffDelay := 0.0; lshh101Cfg.Inh := 0; lshh101Cfg.FailMode := 0; lshh101Cfg.SimValue := FALSE;
  (* LIC-101：正動作（液面が高いほど払い出し弁を開く）、基本形 PID *)
  lic101Cfg.Action := 1; lic101Cfg.Alg := 0; lic101Cfg.EuLo := 0.0; lic101Cfg.EuHi := 100.0; lic101Cfg.PB := 120.0; lic101Cfg.TI := 300.0; lic101Cfg.TD := 0.0;
  lic101Cfg.MvLo := 0.0; lic101Cfg.MvHi := 100.0; lic101Cfg.TrkEndMan := FALSE; lic101Cfg.SP := 50.0; lic101Cfg.MV := 44.6; lic101Cfg.Mode := 0;
  (* LV-101：払い出し調節弁の出力。信号が増えると開く、AO は 4〜20 mA → 0〜32000、失敗で閉（画面定義の failAction）。
     ポジショナーの開度信号（AI、0〜100 % → 0〜32000）で開度の偏差を見る（10 % が 30 s 続いたら警報） *)
  lv101Cfg.Act := 0; lv101Cfg.RawLo := 0.0; lv101Cfg.RawHi := 32000.0; lv101Cfg.SafePct := 0.0; lv101Cfg.PosUse := TRUE;
  lv101Cfg.PosRawLo := 0.0; lv101Cfg.PosRawHi := 32000.0; lv101Cfg.DevLim := 10.0; lv101Cfg.DevHys := 2.0; lv101Cfg.DevT := 30.0;
  lv101Cfg.ManPct := 0.0; lv101Cfg.Mode := 1;
  (* IL-101：C&E 表（手動リセット・運転員・ファーストアウトあり）。原因 1 = LSHH-101 動作 *)
  il101Cfg.ResetMode := 0; il101Cfg.ResetBy := 1; il101Cfg.FoEn := TRUE;
  FOR k := 1 TO 8 DO
    il101Cfg.Delay[k] := 0.0;
  END_FOR;
END_IF;

(* ---- 起動の手順（デモだけ）。Init の後、時間を進めず（dt 0）受付箱に 3 件入れる ---- *)
ini := Init;
IF Init THEN
  startStep := 1;
  Started := FALSE;
  secs := 0;
  secFrac := 0.0;
  bSeq := 0;
END_IF;
IF Started THEN
  dtx := dt;
ELSE
  dtx := 0.0;
END_IF;
IF NOT (dtx > 0.0) THEN
  dtx := 0.0;
END_IF;
secFrac := secFrac + dtx;
WHILE secFrac >= 1.0 DO
  secs := secs + 1;
  secFrac := secFrac - 1.0;
END_WHILE;

(* ---- 模擬 A（Init では先に機器の位置を入れる：デモは運転・開から） ---- *)
IF ini THEN
  mP(Init := TRUE);
  mV(Init := TRUE);
END_IF;
flow(dt := dtx, Init := ini, PumpOn := mP.X >= 1.0, ValveOn := mV.X >= 1.0, Mv := lv101.OutPct, Stuck := ValveStuck, Heat := Heat, LtFault := LtFault,
  Elapsed := DINT_TO_REAL(secs) + secFrac, Phase0 := Phase0,
  LtLo := lt101Cfg.EuLo, LtHi := lt101Cfg.EuHi, TtLo := tt101Cfg.EuLo, TtHi := tt101Cfg.EuHi, PtLo := pt101Cfg.EuLo, PtHi := pt101Cfg.EuHi);

(* ---- 受付箱。起動の手順のあいだはこのプログラムが書き、終わったら Node-RED の受付箱に切り替える ---- *)
dispInit := ini;
IF Started THEN
  IF startStep = 4 THEN
    dispInit := TRUE;                           (* 切り替えたスキャン：入っていた要求は処理しない *)
    startStep := 5;
  END_IF;
  bSeq := BoxSeq; bTag := BoxTag; bItem := BoxItem; bValue := BoxValue; bWriter := BoxWriter;
END_IF;
disp(BoxSeq := bSeq, BoxTag := bTag, BoxItem := bItem, BoxValue := bValue, BoxWriter := bWriter, dt := dtx, Init := dispInit,
  Cfg := dispCfg, Ports := ports);

(* ---- 制御（シミュレーターと同じ順） ---- *)
lsContact := NOT flow.LsFloat;
lshh101(In := lsContact, ChFault := FALSE, dt := dtx, Init := ini, ReqSeq := ports[6].Seq, ReqItem := ports[6].Item,
  ReqValue := ports[6].Value, ReqWriter := ports[6].Writer, Cfg := lshh101Cfg);
ports[6].AckSeq := lshh101.AckSeq; ports[6].Result := lshh101.Result;
lt101(In := flow.RawLT, ChFault := FALSE, dt := dtx, Init := ini, ReqSeq := ports[3].Seq, ReqItem := ports[3].Item,
  ReqValue := ports[3].Value, ReqWriter := ports[3].Writer, Cfg := lt101Cfg);
ports[3].AckSeq := lt101.AckSeq; ports[3].Result := lt101.Result;
tt101(In := flow.RawTT, ChFault := FALSE, dt := dtx, Init := ini, ReqSeq := ports[4].Seq, ReqItem := ports[4].Item,
  ReqValue := ports[4].Value, ReqWriter := ports[4].Writer, Cfg := tt101Cfg);
ports[4].AckSeq := tt101.AckSeq; ports[4].Result := tt101.Result;
pt101(In := flow.RawPT, ChFault := FALSE, dt := dtx, Init := ini, ReqSeq := ports[5].Seq, ReqItem := ports[5].Item,
  ReqValue := ports[5].Value, ReqWriter := ports[5].Writer, Cfg := pt101Cfg);
ports[5].AckSeq := pt101.AckSeq; ports[5].Result := pt101.Result;
(* LIC-101 は LV-101 の戻り信号で追従する（MAN・安全側・AO の異常のとき）。戻り信号は前のスキャンの値（Blocks PB_AnaOut 5 章） *)
lic101(PV := lt101.PV, PvBad := lt101.Bad, TrkOn := NOT lv101.BkOk, TrkVal := lv101.BkVal, dt := dtx, Init := ini, ReqSeq := ports[7].Seq, ReqItem := ports[7].Item,
  ReqValue := ports[7].Value, ReqWriter := ports[7].Writer, Cfg := lic101Cfg);
ports[7].AckSeq := lic101.AckSeq; ports[7].Result := lic101.Result;
lv101(In := lic101.MV, Safe := FALSE, ChFault := FALSE, PosIn := (flow.ValvePos / 100.0) * 32000.0, PosFault := FALSE, dt := dtx, Init := ini, ReqSeq := ports[9].Seq,
  ReqItem := ports[9].Item, ReqValue := ports[9].Value, ReqWriter := ports[9].Writer, Cfg := lv101Cfg);
ports[9].AckSeq := lv101.AckSeq; ports[9].Result := lv101.Result;
IF NowReal > 0 THEN nowS := NowReal; ELSE nowS := Now0 + DINT_TO_UDINT(secs); END_IF;
il101(In1 := lshh101.Active, Now := nowS, dt := dtx, Init := ini, ReqSeq := ports[8].Seq, ReqItem := ports[8].Item,
  ReqValue := ports[8].Value, ReqWriter := ports[8].Writer, Cfg := il101Cfg);
ports[8].AckSeq := il101.AckSeq; ports[8].Result := il101.Result;
(* 機器：IL-101 の動作で P-101 停止・XV-101 閉（C&E 表）。機器を呼んだら、その DO で模擬 B を動かす *)
p101(FbOn := mP.FbOn, FbOff := mP.FbOff, Intlk := il101.Trip, Perm := TRUE, Local := FALSE, dt := dtx, Init := ini,
  ReqSeq := ports[1].Seq, ReqItem := ports[1].Item, ReqValue := ports[1].Value, ReqWriter := ports[1].Writer, Cfg := p101Cfg);
ports[1].AckSeq := p101.AckSeq; ports[1].Result := p101.Result;
IF NOT ini THEN
  mP(dt := dtx, Init := FALSE, Out := p101.Out, StrokeS := p101Cfg.StrokeT);
END_IF;
xv101(FbOn := mV.FbOn, FbOff := mV.FbOff, Intlk := il101.Trip, Perm := TRUE, Local := FALSE, dt := dtx, Init := ini,
  ReqSeq := ports[2].Seq, ReqItem := ports[2].Item, ReqValue := ports[2].Value, ReqWriter := ports[2].Writer, Cfg := xv101Cfg);
ports[2].AckSeq := xv101.AckSeq; ports[2].Result := xv101.Result;
IF NOT ini THEN
  mV(dt := dtx, Init := FALSE, Out := xv101.Out, StrokeS := xv101Cfg.StrokeT);
END_IF;

(* ---- 起動の手順：P-101 起動 → XV-101 開 → LIC-101 AUT（書いた人 = 運転員） ---- *)
IF (NOT Started) AND (NOT ini) THEN
  IF disp.BoxAck = bSeq THEN
    IF startStep = 1 THEN
      bSeq := 1; bTag := 1; bItem := 1; bValue := 1.0; bWriter := 1;
      startStep := 2;
    ELSIF startStep = 2 THEN
      bSeq := 2; bTag := 2; bItem := 1; bValue := 1.0; bWriter := 1;
      startStep := 3;
    ELSIF startStep = 3 THEN
      bSeq := 3; bTag := 7; bItem := 1; bValue := 1.0; bWriter := 1;
      startStep := 4;
    ELSIF startStep = 4 THEN
      Started := TRUE;
    END_IF;
  END_IF;
END_IF;

Level := flow.Level;
Temp := flow.Temp;
Press := flow.Press;
BoxAck := disp.BoxAck;
BoxResult := disp.BoxResult;

(* ---- 写し（番地の像） ---- *)
(* ---- ここから gen.mjs が作る（手で直さない） ---- *)
  W[0] := INT_TO_WORD(disp.Alive);
  W[1] := disp.STS;
  W[2] := disp.DIAG;
  W[10] := INT_TO_WORD(disp.BoxAck);
  W[11] := INT_TO_WORD(disp.BoxResult);
  W[32] := p101.STS;
  W[33] := p101.MODE;
  W[34] := p101.ALM;
  W[35] := p101.DIAG;
  W[36] := BOOL_TO_WORD(p101.Out) OR SHL(BOOL_TO_WORD(p101.Target), 1) OR SHL(BOOL_TO_WORD(p101.State = 1), 2) OR SHL(BOOL_TO_WORD(p101.State = 0), 3) OR SHL(BOOL_TO_WORD(p101.FbOn), 4) OR SHL(BOOL_TO_WORD(p101.Intlk), 5) OR SHL(BOOL_TO_WORD(p101.Perm), 6) OR SHL(BOOL_TO_WORD(p101.FbOff), 7);
  W[37] := INT_TO_WORD(p101.State);
  R[16] := p101.Travel;
  R[17] := p101.Remain;
  D[18] := p101Cfg.RunHours;
  D[19] := p101Cfg.Starts;
  R[20] := p101Cfg.MonTOn;
  R[21] := p101Cfg.MonTOff;
  R[22] := p101Cfg.StrokeT;
  R[23] := p101Cfg.StatT;
  W[64] := xv101.STS;
  W[65] := xv101.MODE;
  W[66] := xv101.ALM;
  W[67] := xv101.DIAG;
  W[68] := BOOL_TO_WORD(xv101.Out) OR SHL(BOOL_TO_WORD(xv101.Target), 1) OR SHL(BOOL_TO_WORD(xv101.State = 1), 2) OR SHL(BOOL_TO_WORD(xv101.State = 0), 3) OR SHL(BOOL_TO_WORD(xv101.FbOn), 4) OR SHL(BOOL_TO_WORD(xv101.Intlk), 5) OR SHL(BOOL_TO_WORD(xv101.Perm), 6) OR SHL(BOOL_TO_WORD(xv101.FbOff), 7);
  W[69] := INT_TO_WORD(xv101.State);
  R[32] := xv101.Travel;
  R[33] := xv101.Remain;
  D[34] := xv101Cfg.RunHours;
  D[35] := xv101Cfg.Starts;
  R[36] := xv101Cfg.MonTOn;
  R[37] := xv101Cfg.MonTOff;
  R[38] := xv101Cfg.StrokeT;
  R[39] := xv101Cfg.StatT;
  W[96] := lt101.STS;
  W[97] := lt101.MODE;
  W[98] := lt101.ALM;
  W[99] := lt101.DIAG;
  R[48] := lt101.PV;
  R[49] := lt101.mA;
  R[50] := lt101Cfg.EuLo;
  R[51] := lt101Cfg.EuHi;
  R[52] := lt101Cfg.LimHH;
  R[53] := lt101Cfg.LimH;
  R[54] := lt101Cfg.LimL;
  R[55] := lt101Cfg.LimLL;
  R[56] := lt101Cfg.Hys;
  R[57] := lt101Cfg.FilterT;
  W[100] := lt101Cfg.Inh;
  R[58] := lt101Cfg.SimValue;
  W[128] := tt101.STS;
  W[129] := tt101.MODE;
  W[130] := tt101.ALM;
  W[131] := tt101.DIAG;
  R[64] := tt101.PV;
  R[65] := tt101.mA;
  R[66] := tt101Cfg.EuLo;
  R[67] := tt101Cfg.EuHi;
  R[68] := tt101Cfg.LimHH;
  R[69] := tt101Cfg.LimH;
  R[70] := tt101Cfg.LimL;
  R[71] := tt101Cfg.LimLL;
  R[72] := tt101Cfg.Hys;
  R[73] := tt101Cfg.FilterT;
  W[132] := tt101Cfg.Inh;
  R[74] := tt101Cfg.SimValue;
  W[160] := pt101.STS;
  W[161] := pt101.MODE;
  W[162] := pt101.ALM;
  W[163] := pt101.DIAG;
  R[80] := pt101.PV;
  R[81] := pt101.mA;
  R[82] := pt101Cfg.EuLo;
  R[83] := pt101Cfg.EuHi;
  R[84] := pt101Cfg.LimHH;
  R[85] := pt101Cfg.LimH;
  R[86] := pt101Cfg.LimL;
  R[87] := pt101Cfg.LimLL;
  R[88] := pt101Cfg.Hys;
  R[89] := pt101Cfg.FilterT;
  W[164] := pt101Cfg.Inh;
  R[90] := pt101Cfg.SimValue;
  W[192] := lshh101.STS;
  W[193] := lshh101.MODE;
  W[194] := lshh101.ALM;
  W[195] := lshh101.DIAG;
  W[196] := BOOL_TO_WORD(lshh101.Active) OR SHL(BOOL_TO_WORD(lshh101.InAct), 1) OR SHL(BOOL_TO_WORD(lsContact), 2);
  R[96] := lshh101Cfg.OnDelay;
  R[97] := lshh101Cfg.OffDelay;
  W[197] := lshh101Cfg.Inh;
  W[198] := BOOL_TO_WORD(lshh101Cfg.SimValue);
  W[224] := lic101.STS;
  W[225] := lic101.MODE;
  W[226] := lic101.ALM;
  W[227] := lic101.DIAG;
  W[228] := BOOL_TO_WORD(lic101.BkCas) OR SHL(BOOL_TO_WORD(lic101.TrkOn), 1) OR SHL(BOOL_TO_WORD((lic101.DIAG AND 16#0004) <> 0), 2);
  R[112] := lic101.PV;
  R[113] := lic101.SP;
  R[114] := lic101.MV;
  R[115] := lic101.BkSp;
  R[116] := lic101Cfg.PB;
  R[117] := lic101Cfg.TI;
  R[118] := lic101Cfg.TD;
  R[119] := lic101Cfg.MvLo;
  R[120] := lic101Cfg.MvHi;
  W[256] := il101.STS;
  W[257] := il101.MODE;
  W[258] := il101.ALM;
  W[259] := il101.DIAG;
  W[260] := BOOL_TO_WORD(il101.Trip) OR SHL(BOOL_TO_WORD(il101.ResetReady), 1) OR SHL(BOOL_TO_WORD(il101Cfg.ResetMode = 1), 2) OR SHL(BOOL_TO_WORD(il101Cfg.FoEn), 3) OR SHL(INT_TO_WORD(il101Cfg.ResetBy), 4);
  W[261] := il101.Cause;
  W[262] := il101.Raw;
  W[263] := il101.Mem;
  W[264] := il101.First;
  W[265] := INT_TO_WORD(il101.FirstNo);
  D[128] := UDINT_TO_DINT(il101.FirstTime);
  R[129] := il101Cfg.Delay[1];
  R[130] := il101Cfg.Delay[2];
  R[131] := il101Cfg.Delay[3];
  R[132] := il101Cfg.Delay[4];
  R[133] := il101Cfg.Delay[5];
  R[134] := il101Cfg.Delay[6];
  R[135] := il101Cfg.Delay[7];
  R[136] := il101Cfg.Delay[8];
  W[288] := lv101.STS;
  W[289] := lv101.MODE;
  W[290] := lv101.ALM;
  W[291] := lv101.DIAG;
  W[292] := BOOL_TO_WORD(lv101.BkOk) OR SHL(BOOL_TO_WORD((lv101.DIAG AND 16#0004) <> 0), 1) OR SHL(BOOL_TO_WORD(lv101Cfg.Act = 1), 2) OR SHL(BOOL_TO_WORD(lv101Cfg.PosUse), 3);
  R[144] := lv101.In;
  R[145] := lv101.OutPct;
  R[146] := lv101.Pos;
  R[147] := lv101.Dev;
  R[148] := lv101.mA;
  R[149] := lv101Cfg.DevLim;
  R[150] := lv101Cfg.DevHys;
  R[151] := lv101Cfg.DevT;
  R[152] := lv101Cfg.SafePct;
(* ---- ここまで gen.mjs が作る ---- *)
END_FUNCTION_BLOCK
