import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

function merge(seen, items, start, end) {
  let added=0, repeated=0, outside=0;
  for(const {id,time} of items){
    if(typeof id!=='string'||!id||!Number.isFinite(time))throw Error('invalid_message_metadata');
    if(time<start||time>=end){outside++;continue;}
    if(seen.has(id)){repeated++;continue;}
    seen.add(id);added++;
  }
  return {added,repeated,outside};
}
function validateMerge(){
  const seen=new Set();
  assert.deepEqual(merge(seen,[{id:'old',time:9},{id:'start',time:10},{id:'end',time:20}],10,20),{added:1,repeated:0,outside:2});
  assert.deepEqual(merge(seen,[{id:'start',time:10},{id:'end',time:20},{id:'end',time:20}],10,30),{added:1,repeated:2,outside:0});
  assert.throws(()=>merge(seen,[{id:'',time:10}],10,30),/invalid_message_metadata/);
}
const asTime=v=>{
  const n=Number(v);
  return v!=null && v!=='' && Number.isFinite(n) ? (n<1e12?n*1000:n) : Date.parse(v);
};
function checkWindow(chat,lo,hi){
  const env={...process.env,LARKSUITE_CLI_NO_UPDATE_NOTIFIER:'1',LARKSUITE_CLI_NO_SKILLS_NOTIFIER:'1'};
  const c=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File','X:/Users/demo/.local/bin/lark-cli.ps1','im','+chat-messages-list','--as','user','--chat-id',chat,'--start',new Date(lo).toISOString(),'--end',new Date(hi).toISOString(),'--order','asc','--page-size','20','--page-all','--page-limit','3','--no-reactions','--json'],{windowsHide:true,encoding:'utf8',env,timeout:25000});
  if(c.error?.code==='ETIMEDOUT')throw Error('lark_read_timeout');
  let p;
  try{p=JSON.parse((c.status===0?c.stdout:c.stderr).replace(/^\uFEFF/,''));}
  catch{throw Error('lark_response_unreadable');}
  if(c.status!==0||p?.ok!==true||p?.identity!=='user'){
    const code=String(p?.error?.subtype??p?.error?.code??'unknown').replace(/[^\w-]/g,'').slice(0,40);
    throw Error('lark_read_failed:'+code);
  }
  const data=p.data??{}, items=data.items??data.messages??data.data?.items;
  if(!Array.isArray(items)||p.meta?.pagination?.complete!==true||data.has_more===true)throw Error('lark_pagination_unverified');
  // Only stable IDs and timestamps are held in RAM; do not log or persist raw responses.
  return items.map(m=>({id:m.message_id??m.messageId??m.id,time:asTime(m.create_time??m.created_at??m.at)}));
}
async function run(){
  validateMerge();
  if(process.argv[2]==='--self-test'){console.log('Trial boundary and dedup checks passed');return;}
  const from=Date.parse(process.argv[2]), expected=process.argv[3], repeat=expected?1:3;
  if(!Number.isFinite(from)||from>Date.now()||Date.now()-from>4*3600000||(expected&&!/^[a-f0-9]{64}$/.test(expected)))throw Error('invalid_trial_window');
  const db=new DatabaseSync(fileURLToPath(new URL('../data/monitor.sqlite',import.meta.url)),{readOnly:true});
  try{
    const setting=k=>{const row=db.prepare('SELECT * FROM settings WHERE key=?').get(k);return row?JSON.parse(row[Object.keys(row).find(n=>n!=='key')]):null;};
    const snapshot=id=>db.prepare('SELECT cursor,last_success FROM source_state WHERE source=?').get('chat:'+id);
    const lookup=()=> (setting('chats')??[]).filter(c=>c.enabled && c.id!==setting('botChatId') && /^oc_[\w-]+$/.test(c.id));
    const choices=lookup();
    const fingerprint=id=>createHash('sha256').update(id).digest('hex');
    const selected=expected?choices.find(c=>fingerprint(c.id)===expected):choices.find(c=>snapshot(c.id)?.cursor);
    if(!selected)throw Error('original_selected_chat_unavailable');
    const before=JSON.stringify(choices.map(c=>[fingerprint(c.id),snapshot(c.id)]));
    const seen=new Set(),summary=[];
    for(let i=0;i<repeat;i++){
      if(repeat>1)await delay(12000);
      const end=Math.floor(Date.now()/1000)*1000;
      const rows=checkWindow(selected.id,Math.floor(from/1000)*1000,end);
      const first=merge(seen,rows,from,end);
      let reconfirmed=0;
      if(expected&&first.added){
        const replay=checkWindow(selected.id,Math.floor(from/1000)*1000,end);
        const second=merge(seen,replay,from,end);
        if(second.added!==0||second.repeated!==first.added)throw Error('same_window_recheck_changed');
        reconfirmed=second.repeated;
      }
      summary.push({...first,reconfirmed,end:new Date(end).toISOString()});
    }
    const cursorUnchanged=before===JSON.stringify(lookup().map(c=>[fingerprint(c.id),snapshot(c.id)]));
    assert.equal(cursorUnchanged,true);
    console.log(JSON.stringify({start:new Date(from).toISOString(),chatFingerprint:fingerprint(selected.id),rounds:summary,distinct:seen.size,cursorUnchanged,productionWrites:false}));
  }finally{db.close();}
}
run().catch(e=>{console.error(String(e.message).slice(0,120));process.exitCode=1;});
