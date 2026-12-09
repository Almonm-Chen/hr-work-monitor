
import React, { useEffect, useRef } from 'react';
import { isSpotlightFlick, spotlightCapsule, spotlightPolygon } from './spotlight-geometry.mjs';

export function Sheet({ title, kicker, close, children, wide = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector('[data-initial-focus]')?.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return <dialog className={'workspaceSheet'+(wide?' wide':'')} ref={ref} aria-labelledby="sheet-title"
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===e.currentTarget) close();}}>
    <div className="sheetContent">
      <div className="sheetHeading"><div><p className="eyebrow">{kicker}</p><h2 id="sheet-title">{title}</h2></div>
        <button className="iconClose" type="button" aria-label="关闭侧栏" onClick={close}>×</button></div>
      {children}
    </div>
  </dialog>;
}

export function Glyph({ name }) {
  const paths = {
    '今天':'M4 6h16v14H4z M4 10h16 M8 3v5 M16 3v5',
    '招聘进展':'M4 6h16 M4 12h11 M4 18h7 M17 10l2 2-2 2',
    '等待回复':'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2',
    '待确认':'M4 6h16v13H4z M4 13h5l2 2h2l2-2h5',
    '全部任务':'M8 6h12 M8 12h12 M8 18h12 M4 6h.1 M4 12h.1 M4 18h.1',
    '来源与运行状态':'M3 12h4l3-7 4 14 3-7h4',
  };
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

// One shadow for the page; only the title gets a clipped alternate copy.
export function useWorkspaceSpotlight() {
  const ref=useRef(null);
  useEffect(()=>{
    const shell=ref.current;
    const motion=window.matchMedia('(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference) and (forced-colors:none)');
    const ignore='button,a,input,select,textarea,label,summary,dialog,.boardOverlay,.mastCopy,[contenteditable]';
    const canvas='.editorial,main,.mastTitle,.homeLayout,.workQueue,.queueSections,.queueGroup,.queueGroup > div:last-child,.taskSection,.taskList';
    let pointer=null, tail=null, start=null, frame=0, dragging=false, settle=false, lastFrame=0;
    function queue(){
      if(pointer&&!frame) frame=window.requestAnimationFrame(paint);
    }
    function paint(now){
      frame=0;
      if(!pointer||!motion.matches)return;
      const title=shell.querySelector('.mastTitle');
      if(!title)return;
      const rect=title.getBoundingClientRect();
      shell.style.setProperty('--spot-x',pointer.x+'px');
      shell.style.setProperty('--spot-y',pointer.y+'px');
      title.style.setProperty('--title-x',(pointer.x-rect.left)+'px');
      title.style.setProperty('--title-y',(pointer.y-rect.top)+'px');
      shell.dataset.spot='on';
      if(dragging||settle){
        const dt=Math.min(32,Math.max(8,now-(lastFrame||now-16)));
        lastFrame=now;
        tail??=pointer;
        const mix=1-Math.exp(-dt/(dragging?118:62));
        tail={x:tail.x+(pointer.x-tail.x)*mix,y:tail.y+(pointer.y-tail.y)*mix};
        const distance=Math.hypot(pointer.x-tail.x,pointer.y-tail.y);
        if(distance>=.55){
          const radius=Math.min(112,Math.max(72,window.innerWidth*.08));
          const points=spotlightCapsule(pointer,tail,radius);
          shell.style.setProperty('--spot-shape',spotlightPolygon(points));
          title.style.setProperty('--title-shape',spotlightPolygon(points,rect.left,rect.top));
          queue();
          return;
        }
      }
      settle=false;lastFrame=0;
      tail=pointer;
      shell.style.removeProperty('--spot-shape');
      title.style.removeProperty('--title-shape');
    }
    function releaseCapture(){
      const id=start?.id;
      start=null;
      if(id!==undefined&&shell.hasPointerCapture(id))shell.releasePointerCapture(id);
    }
    function clear(){
      releaseCapture();
      pointer=null;tail=null;dragging=false;settle=false;lastFrame=0;
      if(frame)window.cancelAnimationFrame(frame);
      frame=0;
      delete shell.dataset.spot;
      delete shell.dataset.spotDrag;
      shell.style.removeProperty('--spot-shape');
      shell.querySelector('.mastTitle')?.style.removeProperty('--title-shape');
    }
    function down(event){
      const target=event.target;
      if(!motion.matches||event.pointerType!=='mouse'||event.button!==0||
        !(target instanceof Element)||target.closest(ignore)||!target.matches(canvas)||
        shell.querySelector('dialog[open],.boardOverlay'))return;
      pointer={x:event.clientX,y:event.clientY,time:event.timeStamp};
      tail=pointer;
      start={...pointer,id:event.pointerId};
      settle=false;lastFrame=0;
      event.preventDefault();
      queue();
    }
    function move(event){
      if(event.pointerType!=='mouse'||!motion.matches){clear();return;}
      const previous=pointer;
      pointer={x:event.clientX,y:event.clientY,time:event.timeStamp};
      if(!event.buttons&&previous&&isSpotlightFlick(previous,pointer)){
        if(!settle)tail=previous;
        settle=true;
      }
      if(start?.id===event.pointerId && !dragging && event.buttons&1 &&
          Math.hypot(pointer.x-start.x,pointer.y-start.y)>=5){
        dragging=true;
        shell.dataset.spotDrag='on';
        shell.setPointerCapture(event.pointerId);
      }
      queue();
    }
    function up(event){
      if(start?.id!==event.pointerId)return;
      if(dragging){
        pointer={x:event.clientX,y:event.clientY,time:event.timeStamp};
        if(pointer.x<0||pointer.y<0||pointer.x>=window.innerWidth||pointer.y>=window.innerHeight){clear();return;}
      }
      settle=dragging;
      dragging=false;
      delete shell.dataset.spotDrag;
      releaseCapture();
      queue();
    }
    function leave(){if(!dragging)clear();}
    shell.addEventListener('pointerdown',down);
    shell.addEventListener('pointermove',move,{passive:true});
    shell.addEventListener('pointerleave',leave);
    shell.addEventListener('pointercancel',clear);
    window.addEventListener('pointerup',up);
    window.addEventListener('blur',clear);
    window.addEventListener('scroll',queue,{passive:true});
    window.addEventListener('resize',queue,{passive:true});
    motion.addEventListener('change',clear);
    return ()=>{
      shell.removeEventListener('pointerdown',down);
      shell.removeEventListener('pointermove',move);
      shell.removeEventListener('pointerleave',leave);
      shell.removeEventListener('pointercancel',clear);
      window.removeEventListener('pointerup',up);
      window.removeEventListener('blur',clear);
      window.removeEventListener('scroll',queue);
      window.removeEventListener('resize',queue);
      motion.removeEventListener('change',clear);
      clear();
    };
  },[]);
  return ref;
}

export function Masthead({title,secondary,subtitle,theme}) {
  return <div className={`mastTitle mast-${theme}`}>
    <div className="mastCopy"><h1>{title}</h1><p className="sub">{subtitle}</p></div>
    <div className="mastReveal" aria-hidden="true"><div className="mastCopy"><strong>{secondary}</strong><p>{subtitle}</p></div></div>
  </div>;
}
