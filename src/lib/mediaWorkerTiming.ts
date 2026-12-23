/** Constant-space, privacy-safe worker telemetry. Only a fixed set of phases
 * and counters is retained. No project, filename, photo ID, key or error text. */
const PHASES=['getSpool','verifySource','metadata','originalPutHead','canonicalHead','thumbRender','thumbPutHead','thumbQualityPrecheck','displayRender','displayPutHead','stageTotal','dbPublish','jobTotal'] as const
type Phase=typeof PHASES[number]
export type MediaJobTiming={sourceBytes:number;raw:boolean;canonicalOriginal?:boolean;thumbEncodes?:number;displayEncodes?:number;phases:Partial<Record<Phase,number>>}
export async function timeMediaPhase<T>(job:MediaJobTiming,phase:Phase,fn:()=>Promise<T>):Promise<T>{
 const start=performance.now()
 try{return await fn()}finally{job.phases[phase]=performance.now()-start}
}
type StageStat={count:number;sumMs:number;maxMs:number}
function fresh(){return {jobs:0,completed:0,failedOrRetried:0,raw:0,canonicalOriginal:0,sourceBytes:0,thumbEncodes:0,displayEncodes:0,displayReused:0,displaySecondEncode:0,phases:{} as Partial<Record<Phase,StageStat>>}}
/** One log after every 20 attempts; observed phases in failed attempts are
 * included, with count per phase so incomplete jobs do not distort means. */
export function createMediaTimingReporter(batchSize=20,emit:(line:string)=>void=line=>console.info(line)){
 if(!Number.isSafeInteger(batchSize)||batchSize<1)throw new Error('Invalid media timing batch size')
 let stats=fresh()
 return (job:MediaJobTiming,completed:boolean)=>{
  stats.jobs++
  if(completed)stats.completed++;else stats.failedOrRetried++
  if(job.raw)stats.raw++
  if(job.canonicalOriginal)stats.canonicalOriginal++
  if(Number.isSafeInteger(job.sourceBytes)&&job.sourceBytes>0)stats.sourceBytes+=job.sourceBytes
  stats.thumbEncodes+=job.thumbEncodes??0
  stats.displayEncodes+=job.displayEncodes??0
  if(job.displayEncodes===0)stats.displayReused++
  if(job.displayEncodes===2)stats.displaySecondEncode++
  for(const phase of PHASES){
   const elapsed=job.phases[phase]
   if(elapsed===undefined||!Number.isFinite(elapsed)||elapsed<0)continue
   const value=stats.phases[phase]??={count:0,sumMs:0,maxMs:0}
   value.count++;value.sumMs+=elapsed;value.maxMs=Math.max(value.maxMs,elapsed)
  }
  if(stats.jobs===batchSize){
   const {phases,...counts}=stats
   const summary=Object.fromEntries(Object.entries(phases).map(([name,value])=>[name,{count:value.count,meanMs:Math.round(value.sumMs/value.count),maxMs:Math.round(value.maxMs)}]))
   stats=fresh()
   try{emit('[snapflare-media-timing] '+JSON.stringify({...counts,phases:summary}))}catch{/* telemetry must never affect publication */}
  }
 }
}
