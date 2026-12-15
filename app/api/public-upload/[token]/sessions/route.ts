import {supabase} from '@/lib/supabase/server'
import {findFolderByCustomerUploadToken} from '@/lib/folderSettings'

export async function GET(req: Request, context: {params: Promise<{token:string}>}) {
  const ids = new URL(req.url).searchParams.getAll('id')
  if(!ids.length || ids.length > 50 || ids.some(id => !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)))
    return Response.json({}, {status:400})
  const {token} = await context.params
  const folder = await findFolderByCustomerUploadToken(token)
  if(!folder) return Response.json({}, {status:404})
  const {data,error} = await supabase.from('upload_sessions').select('id,status')
    .eq('project_id',folder.project_id).eq('folder_id',folder.id)
    .eq('upload_source','customer_qr').in('id',ids)
  if(error) return Response.json({}, {status:503})
  return Response.json({data},{headers:{'Cache-Control':'private, no-store'}})
}
