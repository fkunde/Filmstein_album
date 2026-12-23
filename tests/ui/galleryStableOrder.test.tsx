import {expect,it,vi} from 'vitest'
vi.mock('@/lib/resolvePhotoPublicUrl',()=>({resolvePhotoPublicUrl:(row:any)=>row?.object_key||''}))
import {mapRowToPhoto} from '../../src/lib/mapPhoto'
import {earliestSourceUpload,sortGalleryPhotos} from '../../src/lib/photoGalleryOrder'

const t = (second:number) => new Date(Date.UTC(2026,11,23,14,0,second)).toISOString()
const placeholder=(id:string,name:string,date:string)=>mapRowToPhoto({
  global_photo_id:id,updated_at:t(30),metadata:{pending_upload:{status:'processing',created_at:date,file_name:name}}
})
const rendered=(id:string,name:string,date:string,finished:string,shared=false)=>mapRowToPhoto({
  global_photo_id:id,updated_at:finished,gallery_uploaded_at:date,
  metadata:shared?null:{gallery_uploaded_at:date},
  first_original_file:{object_key:'fixture/original',original_file_name:name,created_at:finished},
  latest_display_file:{object_key:'fixture/display',file_name:name.replace(/\.jpg$/,'_v1.jpg'),original_file_name:name,created_at:finished}
})

it('preserves chronological and filename placement while async images finish out of order',()=>{
  const before=[placeholder('a','ABC.jpg',t(1)),placeholder('b','ABC_001.jpg',t(2)),placeholder('c','ZZZ.jpg',t(3))]
  const after=[rendered('b','ABC_001.jpg',t(2),t(12)),rendered('a','ABC.jpg',t(1),t(40)),before[2]]
  for (const key of ['date','name'] as const) for(const direction of ['asc','desc'] as const){
    const expected=sortGalleryPhotos(before,key,direction).map(p=>p.id)
    expect(sortGalleryPhotos(after,key,direction).map(p=>p.id)).toEqual(expected)
  }
  expect(before[0].isPlaceholder).toBe(true)
  expect(after[1].isPlaceholder).toBe(false)
  expect(after[1].uploadedAt).toBe(before[0].uploadedAt)
  expect(rendered('a','ABC.jpg',t(1),t(40),true).uploadedAt).toBe(t(1))
})

it('historical photos use earliest original/RAW creation, not current display or edit',()=>{
 const first=earliestSourceUpload([
  {branch_type:'display',created_at:t(2)},
  {branch_type:'original',created_at:t(8)},
  {branch_type:'raw',created_at:t(4)},
  {branch_type:'original',created_at:'bad-date'},
  {branch_type:'original',created_at:t(30)}
 ])
 expect(first).toBe(t(4))
 const mapped=mapRowToPhoto({global_photo_id:'old',first_source_created_at:first,
  first_original_file:{created_at:t(8),file_name:'IMG100.jpg'},latest_original_file:{created_at:t(25)},latest_display_file:{created_at:t(26)},updated_at:t(30)})
 expect(mapped.uploadedAt).toBe(t(4))
 expect(mapped.sourceName).toBe('IMG100.jpg')
 expect(earliestSourceUpload([{branch_type:'display',created_at:t(1)}])).toBeUndefined()
})

it('ties are deterministic across changed API input order and explicit sort options still work',()=>{
 const rows=[placeholder('b','same.jpg',t(1)),placeholder('a','same.jpg',t(1))]
 for(const key of ['date','name'] as const) {
  expect(sortGalleryPhotos(rows,key,'asc').map(p=>p.id)).toEqual(['a','b'])
  expect(sortGalleryPhotos(rows.slice().reverse(),key,'desc').map(p=>p.id)).toEqual(['b','a'])
 }
 expect(rows.map(p=>p.id)).toEqual(['b','a'])
})
