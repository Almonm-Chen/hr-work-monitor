// Administrative command, not exposed through HTTP. A successful real replay is required.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../server/store.mjs';
const [start,chatFingerprint]=process.argv.slice(2);
if(!Number.isFinite(Date.parse(start))||!/^[a-f0-9]{64}$/.test(chatFingerprint??''))throw Error('invalid_trial_arguments');
const script=fileURLToPath(new URL('./feishu-readonly-trial.mjs',import.meta.url));
const output=execFileSync(process.execPath,['--disable-warning=ExperimentalWarning',script,start,chatFingerprint],{encoding:'utf8',windowsHide:true,timeout:65000});
const proof=JSON.parse(output.trim());
if(!(proof.chatFingerprint===chatFingerprint&&proof.distinct>0&&proof.rounds?.length===1&&proof.rounds[0].reconfirmed===proof.distinct&&proof.cursorUnchanged===true&&proof.productionWrites===false))throw Error('no_confirmed_real_replay');
const store=new Store(fileURLToPath(new URL('../data/monitor.sqlite',import.meta.url)));
try{
  store.setSetting('personalMessagePilotVerification',{chatFingerprint,distinct:proof.distinct,
    reconfirmed:proof.rounds[0].reconfirmed,cursorUnchanged:true,checkedAt:proof.rounds[0].end});
  console.log(JSON.stringify({verified:true,count:proof.distinct,checkedAt:proof.rounds[0].end}));
}finally{store.close();}
