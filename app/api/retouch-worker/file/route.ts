import { extractWorkerKeyFromRequest, verifyWorkerKey } from '@/lib/retouchWorkerStore'

/** Old VPS image proxy deliberately unavailable; non-R2 originals require migration. */
export async function GET(req: Request) {
  if (!(await verifyWorkerKey(extractWorkerKeyFromRequest(req)))) return Response.json({success:false,error:'Unauthorized worker key'},{status:401})
  return Response.json({success:false,error:'Legacy image proxy disabled; migrate source to R2'},{status:410})
}
