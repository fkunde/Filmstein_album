import {expect,it,vi} from 'vitest'
vi.mock('@/lib/resolvePhotoPublicUrl',()=>({resolvePhotoPublicUrl:(row:any)=>row?.object_key||''}))
import {mapRowToPhoto} from '../../src/lib/mapPhoto'
it('never hands out a stale or unversioned persisted client preview',()=>{
 const row={global_photo_id:'fixture',latest_client_preview_file:{object_key:'https://fixture.invalid/old.jpg',processing_meta:{watermark_signature:'old'}}}
 expect(mapRowToPhoto({...row,project_watermark_signature:'new'}).clientPreviewUrl).toBe('')
 expect(mapRowToPhoto(row).clientPreviewUrl).toBe('')
 expect(mapRowToPhoto({...row,project_watermark_signature:'old'}).clientPreviewUrl).toContain('wv=old')
})
