/**
 * PICOT HMI の Node-RED の設定（HMI 06 の 11 章、HMI 07 の 2 章）。
 * 起動：npm start（このフォルダーで）。先に picot-hmi で npm run build:bridge をしておく。
 *
 * - プロジェクトフォルダーは PICOT_PROJECT で指す（既定は picot-hmi/projects/tank）。
 *   フロー（<プロジェクト>/node-red/flows.json）・画面定義・対応表・記録（records/）はプロジェクトの中。
 * - Node-RED の実行時のファイルは .node-red/（Git に入れない）
 * - このマシンの中だけで聞く（127.0.0.1:1880）。エディターのログインは 3a・3b では無し（HMI 06 の 4 章：リスクとして記録）
 * - 変換・記録の部品（lib/picot-bridge.cjs）とプロジェクトは functionGlobalContext で function ノードに渡す
 */
const path = require("node:path");
const picot = require("./lib/picot-bridge.cjs");

const projectDir = path.resolve(process.env.PICOT_PROJECT ?? path.join(__dirname, "../../projects/tank"));
const project = picot.loadProject(projectDir);
console.log(`[picot] プロジェクト ${project.file.name}（${projectDir}）版 ${project.version}`);

module.exports = {
  uiHost: "127.0.0.1",
  uiPort: Number(process.env.PORT ?? 1880),
  userDir: path.join(__dirname, ".node-red"),
  flowFile: path.join(projectDir, "node-red/flows.json"),
  flowFilePretty: true,
  credentialSecret: false,
  editorTheme: { projects: { enabled: false }, tours: false },
  logging: { console: { level: "info", metrics: false, audit: false } },
  functionGlobalContext: { picot, project },
};
