import { requireAdminApiAuth } from '@/lib/auth/session'
import { getProjectPermissionContext } from '@/lib/auth/projectPermissions'
import { analyzeUploadMetadata, prefetchUploadChecksums } from '@/lib/uploadDirect'
import { analyzeUploadBatch } from '@/lib/analyzeUploadBatch'

export async function POST(req: Request) {
  const auth=await requireAdminApiAuth()
  if(auth instanceof Response) return auth
  try {
    // Guard memory even for clients that omit Content-Length.
    const reader=req.body?.getReader()
    if(!reader) return Response.json({success:false,error:'Missing body'},{status:400})
    const chunks:Uint8Array[]=[];let size=0
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength
      if(size>64*1024){await reader.cancel().catch(()=>{});return Response.json({success:false,error:'Payload too large'},{status:413})}
      chunks.push(value)
    }
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {projectId?:unknown;items?:unknown}
    const projectId=typeof body.projectId==='string'?body.projectId.trim():''
    if(!projectId||!Array.isArray(body.items)||body.items.length<1||body.items.length>100) return Response.json({success:false,error:'Invalid batch'},{status:400})
    const items=body.items.map(x=>({fileName:typeof x?.fileName==='string'?x.fileName.trim():'',checksumSha256:typeof x?.checksumSha256==='string'?x.checksumSha256.trim().toLowerCase():''}))
    if(items.some(x=>!x.fileName||x.fileName.length>255||!/^[a-f0-9]{64}$/.test(x.checksumSha256)))return Response.json({success:false,error:'Invalid item'},{status:400})
    const permission=await getProjectPermissionContext(auth,projectId)
    if(!permission.exists)return Response.json({success:false,error:'Project not found'},{status:404})
    if(!permission.canManageProject)return Response.json({success:false,error:'Forbidden'},{status:403})
    const matches=await prefetchUploadChecksums(projectId,items.map(item=>item.checksumSha256))
    const results=await analyzeUploadBatch(items,item=>analyzeUploadMetadata({projectId,...item,...(matches?.has(item.checksumSha256) ? {prefetchedDuplicate:matches.get(item.checksumSha256)} : {})}))
    return Response.json({success:true,results})
  } catch {return Response.json({success:false,error:'Analysis unavailable'},{status:500})}
}
