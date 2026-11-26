(*
 * タンクのデモ（OpenPLC v4 に送る PROGRAM）。gen.mjs が作る。手で直さない。
 * 番地：HMI 06 の 10.2。表は projects/tank/node-red/tank-blocks.json
 * dt 0.1 s（タスク 100 ms）× 速さ（%MW21）。インターロックの時刻は PLC の時計（NowReal）
 *)
PROGRAM Main
VAR
  demo : TankDemo;
  started : BOOL;
  nowReal : UDINT;
  speed : INT;
  A_MW0 AT %MW0 : INT;  (* Alive *)
  A_MW1 AT %MW1 : WORD;  (* BoxSTS *)
  A_MW2 AT %MW2 : WORD;  (* BoxDIAG *)
  A_MW4 AT %MW4 : INT;  (* BoxTag *)
  A_MW5 AT %MW5 : INT;  (* BoxItem *)
  A_MW6 AT %MW6 : INT;  (* BoxWriter *)
  A_MW8 AT %MW8 : INT;  (* BoxSeq *)
  A_MW10 AT %MW10 : INT;  (* BoxAck *)
  A_MW11 AT %MW11 : INT;  (* BoxResult *)
  A_MW20 AT %MW20 : WORD;  (* Scenario *)
  A_MW21 AT %MW21 : INT;  (* Speed *)
  A_MD0 AT %MD0 : REAL;  (* BoxValue *)
  A_MW32 AT %MW32 : WORD;  (* P-101 STS *)
  A_MW33 AT %MW33 : WORD;  (* P-101 MODE *)
  A_MW34 AT %MW34 : WORD;  (* P-101 ALM *)
  A_MW35 AT %MW35 : WORD;  (* P-101 DIAG *)
  A_MW36 AT %MW36 : WORD;  (* P-101 VAL *)
  A_MW37 AT %MW37 : WORD;  (* P-101 State *)
  A_MD16 AT %MD16 : REAL;  (* P-101 Travel *)
  A_MD17 AT %MD17 : REAL;  (* P-101 Remain *)
  A_MD18 AT %MD18 : DINT;  (* P-101 RunHours *)
  A_MD19 AT %MD19 : DINT;  (* P-101 Starts *)
  A_MD20 AT %MD20 : REAL;  (* P-101 MonTOn *)
  A_MD21 AT %MD21 : REAL;  (* P-101 MonTOff *)
  A_MD22 AT %MD22 : REAL;  (* P-101 StrokeT *)
  A_MD23 AT %MD23 : REAL;  (* P-101 StatT *)
  A_MW64 AT %MW64 : WORD;  (* XV-101 STS *)
  A_MW65 AT %MW65 : WORD;  (* XV-101 MODE *)
  A_MW66 AT %MW66 : WORD;  (* XV-101 ALM *)
  A_MW67 AT %MW67 : WORD;  (* XV-101 DIAG *)
  A_MW68 AT %MW68 : WORD;  (* XV-101 VAL *)
  A_MW69 AT %MW69 : WORD;  (* XV-101 State *)
  A_MD32 AT %MD32 : REAL;  (* XV-101 Travel *)
  A_MD33 AT %MD33 : REAL;  (* XV-101 Remain *)
  A_MD34 AT %MD34 : DINT;  (* XV-101 RunHours *)
  A_MD35 AT %MD35 : DINT;  (* XV-101 Starts *)
  A_MD36 AT %MD36 : REAL;  (* XV-101 MonTOn *)
  A_MD37 AT %MD37 : REAL;  (* XV-101 MonTOff *)
  A_MD38 AT %MD38 : REAL;  (* XV-101 StrokeT *)
  A_MD39 AT %MD39 : REAL;  (* XV-101 StatT *)
  A_MW96 AT %MW96 : WORD;  (* LT-101 STS *)
  A_MW97 AT %MW97 : WORD;  (* LT-101 MODE *)
  A_MW98 AT %MW98 : WORD;  (* LT-101 ALM *)
  A_MW99 AT %MW99 : WORD;  (* LT-101 DIAG *)
  A_MD48 AT %MD48 : REAL;  (* LT-101 PV *)
  A_MD49 AT %MD49 : REAL;  (* LT-101 mA *)
  A_MD50 AT %MD50 : REAL;  (* LT-101 EuLo *)
  A_MD51 AT %MD51 : REAL;  (* LT-101 EuHi *)
  A_MD52 AT %MD52 : REAL;  (* LT-101 LimHH *)
  A_MD53 AT %MD53 : REAL;  (* LT-101 LimH *)
  A_MD54 AT %MD54 : REAL;  (* LT-101 LimL *)
  A_MD55 AT %MD55 : REAL;  (* LT-101 LimLL *)
  A_MD56 AT %MD56 : REAL;  (* LT-101 Hys *)
  A_MD57 AT %MD57 : REAL;  (* LT-101 FilterT *)
  A_MW100 AT %MW100 : WORD;  (* LT-101 Inh *)
  A_MD58 AT %MD58 : REAL;  (* LT-101 SimValue *)
  A_MW128 AT %MW128 : WORD;  (* TT-101 STS *)
  A_MW129 AT %MW129 : WORD;  (* TT-101 MODE *)
  A_MW130 AT %MW130 : WORD;  (* TT-101 ALM *)
  A_MW131 AT %MW131 : WORD;  (* TT-101 DIAG *)
  A_MD64 AT %MD64 : REAL;  (* TT-101 PV *)
  A_MD65 AT %MD65 : REAL;  (* TT-101 mA *)
  A_MD66 AT %MD66 : REAL;  (* TT-101 EuLo *)
  A_MD67 AT %MD67 : REAL;  (* TT-101 EuHi *)
  A_MD68 AT %MD68 : REAL;  (* TT-101 LimHH *)
  A_MD69 AT %MD69 : REAL;  (* TT-101 LimH *)
  A_MD70 AT %MD70 : REAL;  (* TT-101 LimL *)
  A_MD71 AT %MD71 : REAL;  (* TT-101 LimLL *)
  A_MD72 AT %MD72 : REAL;  (* TT-101 Hys *)
  A_MD73 AT %MD73 : REAL;  (* TT-101 FilterT *)
  A_MW132 AT %MW132 : WORD;  (* TT-101 Inh *)
  A_MD74 AT %MD74 : REAL;  (* TT-101 SimValue *)
  A_MW160 AT %MW160 : WORD;  (* PT-101 STS *)
  A_MW161 AT %MW161 : WORD;  (* PT-101 MODE *)
  A_MW162 AT %MW162 : WORD;  (* PT-101 ALM *)
  A_MW163 AT %MW163 : WORD;  (* PT-101 DIAG *)
  A_MD80 AT %MD80 : REAL;  (* PT-101 PV *)
  A_MD81 AT %MD81 : REAL;  (* PT-101 mA *)
  A_MD82 AT %MD82 : REAL;  (* PT-101 EuLo *)
  A_MD83 AT %MD83 : REAL;  (* PT-101 EuHi *)
  A_MD84 AT %MD84 : REAL;  (* PT-101 LimHH *)
  A_MD85 AT %MD85 : REAL;  (* PT-101 LimH *)
  A_MD86 AT %MD86 : REAL;  (* PT-101 LimL *)
  A_MD87 AT %MD87 : REAL;  (* PT-101 LimLL *)
  A_MD88 AT %MD88 : REAL;  (* PT-101 Hys *)
  A_MD89 AT %MD89 : REAL;  (* PT-101 FilterT *)
  A_MW164 AT %MW164 : WORD;  (* PT-101 Inh *)
  A_MD90 AT %MD90 : REAL;  (* PT-101 SimValue *)
  A_MW192 AT %MW192 : WORD;  (* LSHH-101 STS *)
  A_MW193 AT %MW193 : WORD;  (* LSHH-101 MODE *)
  A_MW194 AT %MW194 : WORD;  (* LSHH-101 ALM *)
  A_MW195 AT %MW195 : WORD;  (* LSHH-101 DIAG *)
  A_MW196 AT %MW196 : WORD;  (* LSHH-101 VAL *)
  A_MD96 AT %MD96 : REAL;  (* LSHH-101 OnDelay *)
  A_MD97 AT %MD97 : REAL;  (* LSHH-101 OffDelay *)
  A_MW197 AT %MW197 : WORD;  (* LSHH-101 Inh *)
  A_MW198 AT %MW198 : WORD;  (* LSHH-101 SimValue *)
  A_MW224 AT %MW224 : WORD;  (* LIC-101 STS *)
  A_MW225 AT %MW225 : WORD;  (* LIC-101 MODE *)
  A_MW226 AT %MW226 : WORD;  (* LIC-101 ALM *)
  A_MW227 AT %MW227 : WORD;  (* LIC-101 DIAG *)
  A_MW228 AT %MW228 : WORD;  (* LIC-101 VAL *)
  A_MD112 AT %MD112 : REAL;  (* LIC-101 PV *)
  A_MD113 AT %MD113 : REAL;  (* LIC-101 SP *)
  A_MD114 AT %MD114 : REAL;  (* LIC-101 MV *)
  A_MD115 AT %MD115 : REAL;  (* LIC-101 BkSp *)
  A_MD116 AT %MD116 : REAL;  (* LIC-101 PB *)
  A_MD117 AT %MD117 : REAL;  (* LIC-101 TI *)
  A_MD118 AT %MD118 : REAL;  (* LIC-101 TD *)
  A_MD119 AT %MD119 : REAL;  (* LIC-101 MvLo *)
  A_MD120 AT %MD120 : REAL;  (* LIC-101 MvHi *)
  A_MW256 AT %MW256 : WORD;  (* IL-101 STS *)
  A_MW257 AT %MW257 : WORD;  (* IL-101 MODE *)
  A_MW258 AT %MW258 : WORD;  (* IL-101 ALM *)
  A_MW259 AT %MW259 : WORD;  (* IL-101 DIAG *)
  A_MW260 AT %MW260 : WORD;  (* IL-101 VAL *)
  A_MW261 AT %MW261 : WORD;  (* IL-101 Cause *)
  A_MW262 AT %MW262 : WORD;  (* IL-101 Raw *)
  A_MW263 AT %MW263 : WORD;  (* IL-101 Mem *)
  A_MW264 AT %MW264 : WORD;  (* IL-101 First *)
  A_MW265 AT %MW265 : WORD;  (* IL-101 FirstNo *)
  A_MD128 AT %MD128 : DINT;  (* IL-101 FirstTime *)
  A_MD129 AT %MD129 : REAL;  (* IL-101 Delay1 *)
  A_MD130 AT %MD130 : REAL;  (* IL-101 Delay2 *)
  A_MD131 AT %MD131 : REAL;  (* IL-101 Delay3 *)
  A_MD132 AT %MD132 : REAL;  (* IL-101 Delay4 *)
  A_MD133 AT %MD133 : REAL;  (* IL-101 Delay5 *)
  A_MD134 AT %MD134 : REAL;  (* IL-101 Delay6 *)
  A_MD135 AT %MD135 : REAL;  (* IL-101 Delay7 *)
  A_MD136 AT %MD136 : REAL;  (* IL-101 Delay8 *)
  A_MW288 AT %MW288 : WORD;  (* LV-101 STS *)
  A_MW289 AT %MW289 : WORD;  (* LV-101 MODE *)
  A_MW290 AT %MW290 : WORD;  (* LV-101 ALM *)
  A_MW291 AT %MW291 : WORD;  (* LV-101 DIAG *)
  A_MW292 AT %MW292 : WORD;  (* LV-101 VAL *)
  A_MD144 AT %MD144 : REAL;  (* LV-101 In *)
  A_MD145 AT %MD145 : REAL;  (* LV-101 OutPct *)
  A_MD146 AT %MD146 : REAL;  (* LV-101 Pos *)
  A_MD147 AT %MD147 : REAL;  (* LV-101 Dev *)
  A_MD148 AT %MD148 : REAL;  (* LV-101 mA *)
  A_MD149 AT %MD149 : REAL;  (* LV-101 DevLim *)
  A_MD150 AT %MD150 : REAL;  (* LV-101 DevHys *)
  A_MD151 AT %MD151 : REAL;  (* LV-101 DevT *)
  A_MD152 AT %MD152 : REAL;  (* LV-101 SafePct *)
END_VAR
(* PLC の時計（Unix 秒。CURRENT_DT はランタイムの OS の時計）。速さを変えても時刻は実時間 *)
nowReal := LINT_TO_UDINT(TIME_TO_LINT(CURRENT_DT() - DT#1970-01-01-00:00:00) / 1000);
(* デモの速さ（%MW21、1〜10 倍）。1 スキャンで進める時間を増やす。ST の比べ（test_tank.st）は dt 1.0 *)
speed := LIMIT(1, A_MW21, 10);
demo(dt := 0.1 * INT_TO_REAL(speed), Init := NOT started, Now0 := nowReal, NowReal := nowReal, Phase0 := 0.0,
  Heat := (A_MW20 AND 16#0001) <> 0, LtFault := (A_MW20 AND 16#0002) <> 0, ValveStuck := (A_MW20 AND 16#0004) <> 0,
  BoxSeq := A_MW8, BoxTag := A_MW4, BoxItem := A_MW5, BoxValue := A_MD0, BoxWriter := A_MW6);
started := TRUE;
A_MW0 := WORD_TO_INT(demo.W[0]);
A_MW1 := demo.W[1];
A_MW2 := demo.W[2];
A_MW10 := WORD_TO_INT(demo.W[10]);
A_MW11 := WORD_TO_INT(demo.W[11]);
A_MW32 := demo.W[32];
A_MW33 := demo.W[33];
A_MW34 := demo.W[34];
A_MW35 := demo.W[35];
A_MW36 := demo.W[36];
A_MW37 := demo.W[37];
A_MD16 := demo.R[16];
A_MD17 := demo.R[17];
A_MD18 := demo.D[18];
A_MD19 := demo.D[19];
A_MD20 := demo.R[20];
A_MD21 := demo.R[21];
A_MD22 := demo.R[22];
A_MD23 := demo.R[23];
A_MW64 := demo.W[64];
A_MW65 := demo.W[65];
A_MW66 := demo.W[66];
A_MW67 := demo.W[67];
A_MW68 := demo.W[68];
A_MW69 := demo.W[69];
A_MD32 := demo.R[32];
A_MD33 := demo.R[33];
A_MD34 := demo.D[34];
A_MD35 := demo.D[35];
A_MD36 := demo.R[36];
A_MD37 := demo.R[37];
A_MD38 := demo.R[38];
A_MD39 := demo.R[39];
A_MW96 := demo.W[96];
A_MW97 := demo.W[97];
A_MW98 := demo.W[98];
A_MW99 := demo.W[99];
A_MD48 := demo.R[48];
A_MD49 := demo.R[49];
A_MD50 := demo.R[50];
A_MD51 := demo.R[51];
A_MD52 := demo.R[52];
A_MD53 := demo.R[53];
A_MD54 := demo.R[54];
A_MD55 := demo.R[55];
A_MD56 := demo.R[56];
A_MD57 := demo.R[57];
A_MW100 := demo.W[100];
A_MD58 := demo.R[58];
A_MW128 := demo.W[128];
A_MW129 := demo.W[129];
A_MW130 := demo.W[130];
A_MW131 := demo.W[131];
A_MD64 := demo.R[64];
A_MD65 := demo.R[65];
A_MD66 := demo.R[66];
A_MD67 := demo.R[67];
A_MD68 := demo.R[68];
A_MD69 := demo.R[69];
A_MD70 := demo.R[70];
A_MD71 := demo.R[71];
A_MD72 := demo.R[72];
A_MD73 := demo.R[73];
A_MW132 := demo.W[132];
A_MD74 := demo.R[74];
A_MW160 := demo.W[160];
A_MW161 := demo.W[161];
A_MW162 := demo.W[162];
A_MW163 := demo.W[163];
A_MD80 := demo.R[80];
A_MD81 := demo.R[81];
A_MD82 := demo.R[82];
A_MD83 := demo.R[83];
A_MD84 := demo.R[84];
A_MD85 := demo.R[85];
A_MD86 := demo.R[86];
A_MD87 := demo.R[87];
A_MD88 := demo.R[88];
A_MD89 := demo.R[89];
A_MW164 := demo.W[164];
A_MD90 := demo.R[90];
A_MW192 := demo.W[192];
A_MW193 := demo.W[193];
A_MW194 := demo.W[194];
A_MW195 := demo.W[195];
A_MW196 := demo.W[196];
A_MD96 := demo.R[96];
A_MD97 := demo.R[97];
A_MW197 := demo.W[197];
A_MW198 := demo.W[198];
A_MW224 := demo.W[224];
A_MW225 := demo.W[225];
A_MW226 := demo.W[226];
A_MW227 := demo.W[227];
A_MW228 := demo.W[228];
A_MD112 := demo.R[112];
A_MD113 := demo.R[113];
A_MD114 := demo.R[114];
A_MD115 := demo.R[115];
A_MD116 := demo.R[116];
A_MD117 := demo.R[117];
A_MD118 := demo.R[118];
A_MD119 := demo.R[119];
A_MD120 := demo.R[120];
A_MW256 := demo.W[256];
A_MW257 := demo.W[257];
A_MW258 := demo.W[258];
A_MW259 := demo.W[259];
A_MW260 := demo.W[260];
A_MW261 := demo.W[261];
A_MW262 := demo.W[262];
A_MW263 := demo.W[263];
A_MW264 := demo.W[264];
A_MW265 := demo.W[265];
A_MD128 := demo.D[128];
A_MD129 := demo.R[129];
A_MD130 := demo.R[130];
A_MD131 := demo.R[131];
A_MD132 := demo.R[132];
A_MD133 := demo.R[133];
A_MD134 := demo.R[134];
A_MD135 := demo.R[135];
A_MD136 := demo.R[136];
A_MW288 := demo.W[288];
A_MW289 := demo.W[289];
A_MW290 := demo.W[290];
A_MW291 := demo.W[291];
A_MW292 := demo.W[292];
A_MD144 := demo.R[144];
A_MD145 := demo.R[145];
A_MD146 := demo.R[146];
A_MD147 := demo.R[147];
A_MD148 := demo.R[148];
A_MD149 := demo.R[149];
A_MD150 := demo.R[150];
A_MD151 := demo.R[151];
A_MD152 := demo.R[152];
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK MainTask(INTERVAL := T#100ms, PRIORITY := 0);
    PROGRAM Inst0 WITH MainTask : Main;
  END_RESOURCE
END_CONFIGURATION
