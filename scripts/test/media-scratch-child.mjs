// Test-only adapter using psql against the synthetic private cluster.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {withMediaScratch,recoverMediaScratch} from '../../src/lib/mediaScratch.ts'
const exec=promisify(execFile), psql=process.env.PSQL, root=process.env.SCRATCH_ROOT
const sql=async q=>(await exec(psql,['-XAt','-v','ON_ERROR_STOP=1','-c',`SET ROLE snapflare_media_worker; ${q}`],{env:process.env})).stdout.trim().split('\n').at(-1)
const quote=s=>`'${String(s).replaceAll("'","''")}'`
const budget={
 reserve:async r=>(await sql(`select snapflare_media_scratch.reserve(${quote(r.jobId)},${quote(r.token)},${r.pid},${quote(r.namespace)},${quote(r.workspace)},${r.sourceBytes},${r.outputBytes})`))==='t',
 release:async(id,token)=>(await sql(`select snapflare_media_scratch.release(${quote(id)},${quote(token)})`))==='t',
 list:async()=>JSON.parse(await sql('select coalesce(json_agg(t),\'[]\'::json) from snapflare_media_scratch.list_reservations() t')).map(r=>({jobId:r.job_id,token:r.owner_token,pid:r.owner_pid,namespace:r.pid_namespace,workspace:r.workspace,sourceBytes:Number(r.source_bytes),outputBytes:Number(r.output_bytes)})),
}
if(process.argv[2]==='recover') console.log('RECOVERED',await recoverMediaScratch(root,budget))
else if(process.argv[2]==='hold') await withMediaScratch(root,budget,randomUUID(),400*1024*1024,50*1024*1024,async()=>{console.log('READY');await new Promise(r=>setTimeout(r,30000))})
else if(process.argv[2]==='reject') {try {await withMediaScratch(root,budget,randomUUID(),400*1024*1024,50*1024*1024,async()=>{});process.exitCode=2}catch(e){if(!String(e).includes('capacity'))throw e;console.log('CAPACITY')}}
