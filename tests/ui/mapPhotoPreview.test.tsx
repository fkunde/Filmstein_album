import {expect,it,vi} from 'vitest'
vi.mock('@/lib/resolvePhotoPublicUrl',()=>({resolvePhotoPublicUrl:(row:any)=>row?.object_key||''}))
import {mapRowToPhoto} from '../../src/lib/mapPhoto'
it('never hands out a stale or unversioned persisted client preview',()=>{
 const row={global_photo_id:'fixture',latest_client_preview_file:{object_key:'https://fixture.invalid/old.jpg',processing_meta:{watermark_signature:'old'}}}
 expect(mapRowToPhoto({...row,project_watermark_signature:'new'}).clientPreviewUrl).toBe('')
 expect(mapRowToPhoto(row).clientPreviewUrl).toBe('')
 expect(mapRowToPhoto({...row,project_watermark_signature:'old'}).clientPreviewUrl).toContain('wv=old')
})

it('maps one authoritative large availability flag, including same-resolution oversized retouch',()=>{
 const display={object_key:'d',width:4000,height:2000,file_size_bytes:1024*1024}
 const source={object_key:'camera',width:6000,height:3000,file_size_bytes:10*1024*1024}
 const row={global_photo_id:'fixture',latest_display_file:display,first_original_file:source}
 expect(mapRowToPhoto({...row,latest_original_file:{...display,file_size_bytes:5*1024*1024}}).hasLargeImage).toBe(false)
 const mapped=mapRowToPhoto({...row,latest_original_file:{...display,file_size_bytes:5*1024*1024+1}})
 expect(mapped.hasLargeImage).toBe(true)
 expect(mapped.sizes.full.bytes).toBe(5*1024*1024+1)
 expect(mapped.sizes.source.width).toBe(6000)
 expect(mapRowToPhoto(row).hasLargeImage).toBe(false)
})
