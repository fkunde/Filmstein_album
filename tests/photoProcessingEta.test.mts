import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeRenderProgress, renderEtaMinutes, type RenderPhoto} from '../src/lib/photoProcessingEta.ts';
const p = (id: string, processingState?: string, projectId = 'a'): RenderPhoto => ({id, processingState, projectId});
test('no initial fake ETA; count only uploaded/processing in current project', () => {
 const a = observeRenderProgress(undefined,'a',[p('1','uploaded'),p('2','processing'),p('3','uploading'),p('4','failed'),p('5',undefined),p('6','uploaded','b')],0);
 assert.equal(a.pendingIds.size,2); assert.equal(a.processing,1); assert.equal(renderEtaMinutes(a,0),undefined);
});
test('tracks actual successful completions despite arrivals and ignores deleted or failed photos', () => {
 const a = observeRenderProgress(undefined,'a',Array.from({length:10},(_,i)=>p(String(i),'uploaded')),0);
 const b = observeRenderProgress(a,'a',[p('0'),p('1'),p('2','failed'),...Array.from({length:6},(_,i)=>p(String(i+4),'uploaded')),p('new','uploaded')],10_000);
 assert.equal(b.samples[0].completed,2); assert.equal(b.pendingIds.size,7);assert.equal(renderEtaMinutes(b,10_000),1);
 const c = observeRenderProgress(b,'a',[p('0'),p('1'),p('4'),p('5'),p('6','processing'),p('new','uploaded'),...Array.from({length:40},(_,i)=>p('new'+i,'uploaded'))],20_000);
 assert.equal(c.samples[1].completed,2);assert.equal(c.pendingIds.size,42);assert.equal(renderEtaMinutes(c,20_000),4);
 assert.equal(renderEtaMinutes(c,80_000),undefined);
});
test('clears samples for project switch, empty queue, and stale source', () => {
 const a = observeRenderProgress(undefined,'a',[p('1','uploaded'),p('2','uploaded'),p('3','uploaded')],0);
 const b = observeRenderProgress(a,'a',[p('1'),p('2'),p('3','uploaded')],10_000);
 assert.ok(renderEtaMinutes(b,10_000));
 const c = observeRenderProgress(b,'b',[p('x','uploaded','b')],11_000);
 assert.equal(renderEtaMinutes(c,11_000),undefined);
 const empty = observeRenderProgress(b,'a',[p('3')],12_000);assert.equal(empty.pendingIds.size,0);
 assert.equal(renderEtaMinutes(observeRenderProgress(empty,'a',[p('new','uploaded')],13_000),13_000),undefined);
 assert.equal(renderEtaMinutes(observeRenderProgress(b,'a',[p('3','uploaded')],140_000),140_000),undefined);
});
