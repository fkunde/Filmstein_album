import {beforeEach,describe,expect,it,vi} from 'vitest'

const state = vi.hoisted(() => ({
  sessions: [] as Record<string,any>[], files: [] as Record<string,any>[],
  reads: [] as string[], race: null as Record<string,any>|null, inserts:0,
}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>({id:'admin-test',username:'fixture'})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canManageProject:true})}))
vi.mock('@/lib/uploadClaimReadiness',()=>({uploadClaimsReady:async()=>true}))
vi.mock('@/lib/printCode',()=>({generateUniquePrintCode:async()=>12345}))
vi.mock('@/lib/r2/client',()=>({r2:{send:vi.fn(async()=>{throw Error('unexpected object access')})}}))
vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:vi.fn(async()=>{throw Error('unexpected transfer URL')})}))
vi.mock('@/lib/supabase/server',()=> {
  const supabase={from(table:string){
    let select='',filters:Array<(r:any)=>boolean>=[],cap=Infinity,inserted:any=null
    const get=(r:any,k:string)=>k==='photos.project_id'?r.project_id:k==='processing_meta->>bin_id'?r.bin_id??null:r[k]
    const execute=()=>{
      if(inserted){
        state.inserts++
        if(state.race){state.sessions.push(state.race);state.race=null;return {data:null,error:{code:'23505',message:'active upload already exists'}}}
        return {data:null,error:{code:'23505',message:'duplicate key value violates unique constraint'}}
      }
      state.reads.push(table+':'+select)
      const rows=(table==='upload_sessions'?state.sessions:table==='photo_files'?state.files:[]).filter(r=>filters.every(f=>f(r))).slice(0,cap)
      return {data:rows,error:null}
    }
    const builder:any={select:(s:string)=>{select=s;return builder},eq:(k:string,v:any)=>{filters.push(r=>get(r,k)===v);return builder},
      is:(k:string,v:any)=>{filters.push(r=>get(r,k)===v);return builder},in:(k:string,v:any[])=>{filters.push(r=>v.includes(get(r,k)));return builder},
      limit:(n:number)=>{cap=n;return builder},insert:(rows:any[])=>{inserted=rows[0];return builder},
      single:async()=>{const r=execute();return {...r,data:Array.isArray(r.data)?r.data[0]??null:r.data}},
      maybeSingle:async()=>{const r=execute();return {...r,data:Array.isArray(r.data)?r.data[0]??null:r.data}},
      then:(resolve:any,reject:any)=>Promise.resolve(execute()).then(resolve,reject)}
    return builder
  }}
  return {supabase,createScopedLegacyClaimClient:()=>supabase}
})
import {POST as analyze} from '../../app/api/upload/analyze-batch/route'
import {POST as init} from '../../app/api/upload/direct/init/route'
import {POST as singleAnalyze} from '../../app/api/upload/analyze/route'
const P='00000000-0000-4000-8000-000000000001', Q='00000000-0000-4000-8000-000000000002'
const sha=(i:number)=>i.toString(16).padStart(64,'0')
const claim=(i:number,status:string,project_id=P)=>({id:'session-'+i,project_id,checksum_sha256:sha(i),target_photo_id:'photo-'+i,matched_version_no:null,status})
const canonical=(i:number,fileName:string,photo_id='photo-'+i,bin_id:null|string=null)=>({project_id:P,checksum_sha256:sha(i),photo_id,version_no:1,original_file_name:fileName,branch_type:'original',bin_id})
const req=(body:unknown)=>new Request('http://local.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const item=(i:number,fileName='test.jpg')=>({fileName,checksumSha256:sha(i)})
const initFile=(i:number,fileName='test.jpg')=>init(req({projectId:P,...item(i,fileName),fileSizeBytes:123,requestId:'00000000-0000-4000-8000-000000000088'}))

beforeEach(()=>{state.sessions=[];state.files=[];state.reads=[];state.race=null;state.inserts=0})
describe('duplicate detection from real analysis and init routes',()=>{
  it('uses active acknowledgements and canonical files, not merely initiated or failed sessions',async()=>{
    state.sessions=[claim(1,'uploaded'),claim(2,'processing'),claim(3,'initiated'),claim(4,'failed'),claim(5,'uploaded',Q),claim(6,'completed')]
    state.files=[canonical(7,'existing.jpg'),canonical(8,'same.jpg','a'),canonical(9,'same.jpg','b'),canonical(10,'trash.jpg','trash','event')]
    const response=await analyze(req({projectId:P,items:[item(1),item(2),item(3),item(4),item(5),item(6),item(7,'renamed.jpg'),item(11,'same.jpg'),item(10,'other.jpg')]}))
    expect(response.status).toBe(200)
    const result=(await response.json()).results.map((r:any)=>r.value)
    expect(result.map((v:any)=>v.duplicateState??null)).toEqual(['queued','queued','in_progress',null,null,null,'stored',null,null])
    expect(result[0].reason).toBe('exact checksum duplicate')
    expect(result[2].classification).toBe('unknown')
    expect(result[3].classification).toBe('new_original')
    expect(result[4].classification).toBe('new_original')
    expect(result[5].classification).toBe('new_original')
    expect(result[7]).toMatchObject({reason:'matched existing original filename',matchedPhotoId:null})
    expect(result[8].classification).toBe('new_original')
    // Exactly one bulk active claim and one bulk canonical checksum read, even for misses.
    expect(state.reads.filter(r=>r.startsWith('upload_sessions:'))).toHaveLength(1)
    expect(state.reads.filter(r=>r.startsWith('photo_files:checksum_sha256'))).toHaveLength(1)
  })
  it('single-file preflight and init skip a confirmed but not yet rendered exact duplicate',async()=>{
    state.sessions=[claim(1,'uploaded')]
    const result=await singleAnalyze(req({projectId:P,...item(1)}))
    expect((await result.json()).data.duplicateState).toBe('queued')
    const response=await initFile(1)
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'EXACT_DUPLICATE',duplicateState:'queued'})
    expect(state.inserts).toBe(0)
  })
  it('re-reads after a conflicting atomic claim and distinguishes confirmed from initiated',async()=>{
    state.race=claim(1,'processing')
    let response=await initFile(1)
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'EXACT_DUPLICATE',duplicateState:'queued'})
    state.race=claim(2,'initiated')
    response=await initFile(2)
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'EXACT_UPLOAD_PENDING'})
    expect(state.inserts).toBe(2)
  })
  it('does not silently skip a different hash merely because the same target has a conflict',async()=>{
    state.race=claim(99,'processing')
    const response=await initFile(12)
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'UPLOAD_CONFLICT'})
  })
})
