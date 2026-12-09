import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const workspace=path.resolve(root,'../HRDEMO-Feishu-HR-Workspace');
const runnerData=path.join(workspace,'runner-data','recruiting-monitor');

export const monitorPaths=Object.freeze({
  root,workspace,
  config:path.join(runnerData,'config.json'),
  overrides:path.join(runnerData,'calendar-overrides.json'),
  legacyState:path.join(runnerData,'state.json'),
  legacyLatest:path.join(runnerData,'latest.json'),
});
