import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runProfileQueue } from '../dist/scheduler.js';
import { loadPiTeenConfig } from '../dist/config.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('enforces caps and lets red bypass blocked blue tasks', async () => {
 const active = {blue:0,red:0}; const peak = {blue:0,red:0}; let total=0, peakTotal=0;
 const started=[]; const finished=[];
 const tasks=[...Array.from({length:6},(_,i)=>({id:`b${i}`,p:'blue'})),...Array.from({length:6},(_,i)=>({id:`r${i}`,p:'red'}))];
 await runProfileQueue(tasks,6,t=>t.p,t=>t.p==='blue'?2:4,async t=>{
  started.push(t.id); active[t.p]++; total++; peak[t.p]=Math.max(peak[t.p],active[t.p]); peakTotal=Math.max(peakTotal,total);
  await new Promise(r=>setTimeout(r,5));
  active[t.p]--; total--; finished.push(t.id);
 });
 assert.deepEqual(peak,{blue:2,red:4}); assert.equal(peakTotal,6);
 assert.deepEqual(started.slice(0,6),['b0','b1','r0','r1','r2','r3']);
 assert.equal(new Set(finished).size,12);
});
test('empty queue completes', async()=> { await runProfileQueue([],4,()=>'',()=>1,async()=>assert.fail()); });
test('crashes reject instead of silently reporting success', async()=>{
 await assert.rejects(runProfileQueue([1,2],1,()=>'',()=>1,async()=>{throw new Error('boom');}),/boom/);
});
test('invalid limits fail fast',async()=>{
 await assert.rejects(runProfileQueue([1],2,()=>'',()=>0,async()=>{}),/Invalid profile/);
});
test('config inherits and parses caps, rejecting fractions and zero',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pi-cap-')); const path=join(dir,'config.yaml');
 try {
  const base='output_dir: ./out\nteacher:\n  model: test\n  base_url: http://localhost/v1\n';
  writeFileSync(path,base+'teachers:\n  blue:\n    max_concurrency: "2"\n  red:\n    max_concurrency: 4\n');
  const cfg=loadPiTeenConfig(path); assert.equal(cfg.teachers.blue.max_concurrency,2); assert.equal(cfg.teachers.red.max_concurrency,4);
  for(const cap of ['0','0.5','garbage']) {
   writeFileSync(path,base+`teachers:\n  blue:\n    max_concurrency: ${cap}\n`);
   assert.throws(()=>loadPiTeenConfig(path),/positive integer/);
  }
 } finally { rmSync(dir,{recursive:true,force:true}); }
});
