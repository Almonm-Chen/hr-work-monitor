
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSpotlightFlick, spotlightCapsule, spotlightPolygon } from '../src/spotlight-geometry.mjs';
test('spotlight stretches in the direction of the drag and is capped',()=>{
  const points=spotlightCapsule({x:200,y:100},{x:-1000,y:100},100);
  const xs=points.map(p=>p.x), ys=points.map(p=>p.y);
  assert.equal(Math.max(...xs),300);
  assert.ok(Math.abs(Math.min(...xs)+55)<.001);
  assert.equal(Math.max(...ys),200);
  assert.equal(Math.min(...ys),0);
});
test('zero movement stays round and the header polygon is translated only',()=>{
  const points=spotlightCapsule({x:80,y:90},{x:80,y:90},50);
  assert.ok(points.every(p=>Math.abs(Math.hypot(p.x-80,p.y-90)-50)<.001));
  assert.match(spotlightPolygon(points,10,20),/^polygon\(70.0px 20.0px,/);
});

test('ordinary hover only stretches for a quick swipe, including after idle',()=>{
  const start={x:0,y:0,time:0};
  assert.equal(isSpotlightFlick(start,{x:2,y:1,time:2}),false);
  assert.equal(isSpotlightFlick(start,{x:8,y:0,time:30}),false);
  assert.equal(isSpotlightFlick(start,{x:16,y:0,time:16}),true);
  assert.equal(isSpotlightFlick(start,{x:90,y:90,time:400}),true);
});
