import { isWorkingDate } from '../../hrdemo-feishu-mcp/src/recruiting-monitor.mjs';

export function workHours(at,calendar={},overrides={}){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',hour:'2-digit',hour12:false}).formatToParts(at).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
  return isWorkingDate(at,calendar,overrides) && parts.hour>=9 && parts.hour<18;
}
