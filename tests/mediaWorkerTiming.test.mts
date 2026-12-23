import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {createMediaTimingReporter,timeMediaPhase,type MediaJobTiming} from '../src/lib/mediaWorkerTiming.ts'
test('worker timings emit bounded aggregate only and reset each batch',async()=>{
 const logs:string[]=[]
 const report=createMediaTimingReporter(2,line=>logs.push(line))
 const job:MediaJobTiming={sourceBytes:100,raw:false,thumbEncodes:1,displayEncodes:0,phases:{getSpool:30,metadata:10}}
 report(job,true);assert.equal(logs.length,0)
 const failed:MediaJobTiming={sourceBytes:200,raw:true,phases:{getSpool:10}}
 await assert.rejects(timeMediaPhase(failed,'metadata',async()=>{throw new Error('private data')}))
 report(failed,false);assert.equal(logs.length,1)
 const result=JSON.parse(logs[0].replace('[snapflare-media-timing] ',''))
 assert.deepEqual(result.phases.getSpool,{count:2,meanMs:20,maxMs:30})
 assert.equal(result.jobs,2);assert.equal(result.completed,1);assert.equal(result.failedOrRetried,1);assert.equal(result.sourceBytes,300);assert.equal(result.displayReused,1)
 assert.equal(logs[0].includes('private data'),false)
 report(job,true);assert.equal(logs.length,1)
})
