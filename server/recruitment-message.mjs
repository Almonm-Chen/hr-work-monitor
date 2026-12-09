import { quickReminder } from './quick.mjs';

// Only a complete recruiting-system card with a stable application ID is routed here.
export function schedulingNote(body,at){
  if(typeof body!=='string'||!/^\s*<card title="备注@提醒">[\s\S]*<\/card>\s*$/.test(body))return null;
  const note=body.match(/\*\*备注内容\*\*[：:]([^\n]+)/)?.[1];
  if(!note||!/(?:请|麻烦).{0,12}安排(?:在|面试|时间)/.test(note))return null;
  const link=body.match(/https:\/\/[^\s)"<>]+\/atsx\/talent\/\d+\?[^\s)"<>]+/);
  if(!link)return null;
  const applicationId=new URL(link[0]).searchParams.get('application_id');
  if(!/^\d+$/.test(applicationId??''))return null;
  const digits={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12};
  const normalized=note.replace(/(上午|下午|晚上|中午)(十一|十二|十|[一二三四五六七八九])点/g,(_,period,h)=>`${period}${digits[h]}点`);
  const start=Number.isFinite(Date.parse(at))?quickReminder(normalized,new Date(at)):null;
  return {applicationId,note,start};
}

function routeSchedulingNote(store,message){
  const parsed=schedulingNote(message.body,message.at);
  if(!parsed)return false;
  const candidate=store.candidateState(parsed.applicationId);
  const matched=parsed.start && candidate?.sourceStatus==='ok' && candidate.active!==false
    && Date.parse(candidate.interviewVerifiedAt)>=Date.parse(message.at)
    && Date.now()-Date.parse(candidate.interviewVerifiedAt)<10*60*1000
    && candidate.interviews?.some(i=>i.id && Date.parse(i.start)===Date.parse(parsed.start));
  const key=`message:${message.id}`;
  if(matched){
    store.systemComplete(key,'scheduling_note_matched_verified_interview');
    store.setMessageState(message.id,'resolved_recruitment_note');
  }else{
    const old=store.bySourceKey(key);
    if(!old){
      store.upsertTask({sourceKey:key,kind:'message',title:'待核对约面备注',status:'pending',dueAt:null,remindAt:null,
        details:'备注中的时间是期望面试时间，不能作为约面截止时间；需核对正式排期。',
        source:{type:'feishu-message',messageId:message.id,chatId:message.chatId??message.chat_id,applicationId:parsed.applicationId,requestedInterviewAt:parsed.start,quote:parsed.note}});
    }else if(['open','waiting','pending'].includes(old.status)&&!old.user_reminder_override){
      store.db.prepare("UPDATE tasks SET status='pending',due_at=NULL,remind_at=NULL,next_notify_at=NULL,updated_at=? WHERE id=?").run(new Date().toISOString(),old.id);
      if(old.status!=='pending'||old.due_at||old.remind_at)store.event(old.id,'scheduling_time_requires_review');
    }
    store.setMessageState(message.id,'scheduling_note_review');
  }
  return true;
}
export function interviewCardApplicationId(body){
  if(typeof body!=='string' || !/^\s*<card\b[\s\S]*<\/card>\s*$/.test(body))return null;
  if(!/候选人[：:]/.test(body)||!/面试(?:时间|轮次)[：:]/.test(body))return null;
  const link=body.match(/https:\/\/[^\s)"<>]+\/atsx\/talent\/\d+\?[^\s)"<>]+/);
  if(!link)return null;
  try{return new URL(link[0]).searchParams.get('application_id')?.match(/^\d+$/)?.[0]??null;}catch{return null;}
}

export function routeInterviewCard(store,message){
  if(routeSchedulingNote(store,message))return true;
  const applicationId=interviewCardApplicationId(message.body);
  if(!applicationId || !store.candidateState(applicationId))return false;
  const key=`message:${message.id}`;
  store.systemComplete(key,'recruitment_interview_card_managed_by_hire');
  store.setMessageState(message.id,'ignored_recruitment_card');
  return true;
}

export function reconcileInterviewCardTasks(store){
  let closed=0;
  for(const task of store.tasks().filter(t=>t.kind==='message'&&['open','waiting','pending'].includes(t.status)&&t.source?.messageId)){
    const message=store.message(task.source.messageId);
    if(message && task.source_key===`message:${message.id}` && routeInterviewCard(store,message))closed++;
  }
  return closed;
}
