import {getSignedUrl} from '@aws-sdk/s3-request-presigner'
import {GetObjectCommand} from '@aws-sdk/client-s3'
import {r2} from '@/lib/r2/client'
import {supabase,hasSupabaseServiceRoleKey} from '@/lib/supabase/server'
import {configured,hashKey,displayKey,readBatch,type Claim} from '@/lib/blink'

const reply=(status:number,data:unknown={})=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})

async function sign(job:Claim){
  const bucket=process.env.R2_BUCKET_NAME||''
  const keyName=displayKey(job,bucket,[process.env.R2_PUBLIC_BASE_URL||'',process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL||''])
  const url=keyName?await getSignedUrl(r2,new GetObjectCommand({Bucket:bucket,Key:keyName}),{expiresIn:165}):null
  return {file:job.file_id,lease:job.lease,url,name:job.original_file_name,sha:job.original_sha,displaySha:job.display_sha}
}

export async function POST(request:Request){
  const key=request.headers.get('authorization')?.match(/^Bearer (sfblink_[a-f0-9]{64})$/)?.[1]
  if(!key)return reply(401)
  if(!hasSupabaseServiceRoleKey)return reply(503)
  const p_hash=hashKey(key)
  const body=await request.json().catch(()=>null)
  if(body?.action==='finish'){
    const p_items=readBatch(body.items)
    if(!p_items)return reply(400)
    const {data,error}=await supabase.rpc('blink_finish',{p_hash,p_items})
    if(error)return reply(503)
    return data===null?reply(401):reply(200,{accepted:data})
  }
  if(body?.action!=='claim')return reply(400)
  if(!configured())return reply(503)
  const p_limit=Number.isInteger(body.limit)?Math.max(1,Math.min(20,body.limit)):20
  const {data,error}=await supabase.rpc('blink_claim',{p_hash,p_limit})
  if(error)return reply(503)
  if(!data)return reply(401)
  return reply(200,{jobs:await Promise.all((data as Claim[]).map(sign))})
}
