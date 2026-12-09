export function quickReminder(text,now=new Date()){
  const numbers={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12};
  let input=String(text).replace(/今早|今天早上/g,'今天上午').replace(/明早|明天早上/g,'明天上午').replace(/后天早上/g,'后天上午');
  input=input.replace(/(十一|十二|十|[一二两三四五六七八九])点/g,(_,n)=>`${numbers[n]}点`);
  input=input.replace(/^(上午|下午|晚上|中午)/,'今天$1');
  const match=input.match(/(今天|明天|后天|(?:下周|本周|周)[一二三四五六日天]|\d{1,2}月\d{1,2}日)\s*(上午|下午|晚上|中午)?\s*(\d{1,2})(?:点|:)(半|\d{1,2})?/);
  if(!match)return null;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const value=type=>Number(parts.find(p=>p.type===type)?.value);
  const today=new Date(Date.UTC(value('year'),value('month')-1,value('day')));
  let date;
  if(['今天','明天','后天'].includes(match[1]))date=new Date(today.getTime()+({今天:0,明天:1,后天:2}[match[1]])*86400000);
  else if(match[1].includes('月')){
    const [,month,day]=match[1].match(/(\d{1,2})月(\d{1,2})日/);
    date=new Date(Date.UTC(value('year'),Number(month)-1,Number(day)));
    if(date.getUTCMonth()!==Number(month)-1 || date.getUTCDate()!==Number(day))return null;
  }else{
    const weekdays={一:1,二:2,三:3,四:4,五:5,六:6,日:7,天:7};
    const target=weekdays[match[1].slice(-1)],current=today.getUTCDay()||7;
    const delta=match[1].startsWith('下周')?7-current+target:match[1].startsWith('本周')?target-current:(target-current+7)%7;
    if(delta<0)return null;
    date=new Date(today.getTime()+delta*86400000);
  }
  let hour=Number(match[3]);
  if(['下午','晚上'].includes(match[2])&&hour<12)hour+=12;
  if(match[2]==='中午'&&hour<11)hour+=12;
  const minute=match[4]==='半'?30:Number(match[4]??0);
  if(hour>23||minute>59)return null;
  const result=new Date(date.getTime()+hour*3600000+minute*60000-8*3600000);
  return result>now?result.toISOString():null;
}
