import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.mjs';
import { extractMessage } from '../server/messages.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hr-message-check-'));
const store=new Store(path.join(dir,'db.sqlite'));
try{
  store.saveMessage({id:'om_synthetic',chatId:'oc_synthetic',senderId:'ou_manager',at:new Date().toISOString(),body:'请你明天下午3点跟进测试候选人的约面时间。'});
  const task=await extractMessage(store,{id:'om_synthetic',chatId:'oc_synthetic',senderId:'ou_manager',at:new Date().toISOString(),body:'请你明天下午3点跟进测试候选人的约面时间。'});
  console.log(JSON.stringify({messageState:store.message('om_synthetic').state,taskCreated:Boolean(task),status:task?.status,error:store.message('om_synthetic').error}));
}finally{store.close();fs.rmSync(dir,{recursive:true,force:true});}
