import {withMediaScratch, type ScratchBudget, type ScratchWorkspace} from './mediaScratch.ts'

export type R2ScratchObject = {contentLength:number|undefined;body:AsyncIterable<Uint8Array>|undefined;etag?:string}
export type R2ScratchReader = (bucket:string,key:string,signal:AbortSignal)=>Promise<R2ScratchObject>
/** Only explicit background callers use this path; R2 remains the durable source. */
export async function withR2MediaScratch<T>(args:{
  root:string;budget:ScratchBudget;jobId:string;bucket:string;key:string;sourceBytes:number;outputBytes:number;
  read:R2ScratchReader;signal?:AbortSignal;process:(sourcePath:string,workspace:ScratchWorkspace,source:{etag?:string})=>Promise<T>
}):Promise<T> {
  if(!args.bucket || !args.key || args.key.startsWith('/') || /^https?:/i.test(args.key) || /[\x00-\x1f\\]/.test(args.key) || args.key.split('/').some(part=>part==='..'||part==='.'||!part)) throw new Error('Invalid R2 object reference')
  const deadline=AbortSignal.timeout(300000)
  const signal=args.signal?AbortSignal.any([deadline,args.signal]):deadline
  return withMediaScratch(args.root,args.budget,args.jobId,args.sourceBytes,args.outputBytes,async workspace=>{
    const source=await args.read(args.bucket,args.key,signal)
    if(source.contentLength!==args.sourceBytes || !source.body){
      const body=source.body as {destroy?:()=>void}|undefined
      body?.destroy?.()
      throw new Error('R2 object size unavailable or changed')
    }
    const sourcePath=await workspace.writeSource(source.body,signal)
    return args.process(sourcePath,workspace,{etag:source.etag})
  })
}
