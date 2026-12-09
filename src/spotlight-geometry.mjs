
const STEPS=18;
export function spotlightCapsule(head, tail, radius) {
  const dx=head.x-tail.x, dy=head.y-tail.y;
  const heading=Math.atan2(dy,dx);
  const length=Math.hypot(dx,dy);
  const maxStretch=radius*1.55;
  const scale=length>maxStretch?maxStretch/length:1;
  const ends=[head,{x:head.x-dx*scale,y:head.y-dy*scale}];
  return ends.flatMap((end,i)=>Array.from({length:STEPS+1},(_,step)=>{
    const angle=heading-Math.PI/2+i*Math.PI+step*Math.PI/STEPS;
    return {x:end.x+Math.cos(angle)*radius,y:end.y+Math.sin(angle)*radius};
  }));
}
export const spotlightPolygon=(points,left=0,top=0)=>
  'polygon('+points.map(p=>(p.x-left).toFixed(1)+'px '+(p.y-top).toFixed(1)+'px').join(',')+')';

/** Pixel dead zone avoids stretching from small mouse jitter. */
export function isSpotlightFlick(previous,current) {
  const distance=Math.hypot(current.x-previous.x,current.y-previous.y);
  // The time between samples after a pause includes idle time, not just motion.
  const dt=Math.min(48,Math.max(8,current.time-previous.time));
  return distance>=4 && distance/dt>=.58;
}
