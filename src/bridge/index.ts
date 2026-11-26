/** Node-RED に渡す部品（HMI 06 の 11・12 章）。npm run build:bridge で integrations/node-red/lib/picot-bridge.cjs にする */
export { PlantView, BY_LABEL, WRITER_NO, HIST_POINTS, HIST_INTERVAL_S, BOX_REASON, COMMON_REASON, type BlockRecord, type BlockRecords, type BoxRequest, type WritePlan } from "./plantView";
export { BridgeBase, type BridgeOptions, type PlcBridgeOptions, type ModbusWrite, type Out, type ToClient } from "./bridgeBase";
export { PlcBridge, type BlockMap, type MapRow } from "./plcBridge";
export { ProxyBridge, type ProxyMap, type ProxyPoint } from "./proxyBridge";
export { anaMonCfgFor, anaMonRecord, binMonRecord } from "./records";
export { MemoryStore, type RecordStore, type SoeEvent, type SoeKind, type TrendPoint } from "./recordStore";
