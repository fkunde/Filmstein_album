import {appendFile} from "node:fs/promises"
import {join} from "node:path"

// Never expose a filesystem writer on deployed sites or to cross-origin pages.
export async function POST(request:Request) {
  const host=request.headers.get("host")
  if(process.env.NODE_ENV!=="development" || !host ||
    !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) ||
    request.headers.get("origin")!=="http://"+host) return new Response(null,{status:404})
  if(request.headers.get("content-type")!=="application/json" ||
    !(Number(request.headers.get("content-length"))<=8192))return new Response(null,{status:400})
  const data=await request.json().catch(()=>null)
  if(!data || typeof data.note!=="string" || !data.note.trim() || data.note.length>500 ||
     typeof data.target!=="string" || typeof data.screen!=="string" ||
     !Array.isArray(data.rect)||data.rect.length!==6||!data.rect.every(Number.isSafeInteger))
    return new Response(null,{status:400})
  const entry={time:new Date().toISOString(),screen:data.screen.slice(0,100),
    target:data.target.slice(0,500),rect:data.rect,note:data.note.trim()}
  await appendFile(join(/* turbopackIgnore: true */process.cwd(),".next","snapflare-notes.jsonl"),JSON.stringify(entry)+"\n",{mode:0o600})
  return Response.json({saved:true})
}
