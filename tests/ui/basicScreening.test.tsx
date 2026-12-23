import {beforeEach,expect,it,vi} from 'vitest'
import {extractProjectAiRetouchConfig,uploadActions} from '../../src/lib/aiRetouchConfig'
import {mapRowToPhoto} from '../../src/lib/mapPhoto'
const state=vi.hoisted(()=>({online:false,manage:true,visual:{ai_retouch:{cull_on_upload:true,auto_on_upload:true,enabled:true,preset:'old'}} as any,update:vi.fn((next:any)=>({eq:async()=>{state.visual=next.visual_settings;return {error:null}}}))}))
vi.mock('@/lib/auth/session',()=>({requireAdminApiAuth:async()=>({username:'fixture'})}))
vi.mock('@/lib/auth/projectPermissions',()=>({getProjectPermissionContext:async()=>({exists:true,canAccessProject:true,canManageProject:state.manage,projectRow:{visual_settings:state.visual}})}))
vi.mock('@/lib/automaticRetouch',()=>({enqueueManual:vi.fn(),pendingPhotoIds:async()=>new Set(),photoQueueStatus:vi.fn(),cancelPhotoJobs:vi.fn()}))
vi.mock('@/lib/aiRetouch',async()=>({checkRetouchServiceHealth:async()=>({online:state.online}),...(await import('../../src/lib/aiRetouchConfig')),revertPhotoAiRetouch:vi.fn()}))
vi.mock('@/lib/projectReadCache',()=>({invalidateProjectReadCaches:()=>{}}))
vi.mock('@/lib/supabase/server',()=>({supabase:{from:()=>({update:state.update})}}))
import {POST} from '../../app/api/projects/[id]/ai-retouch/route'
const context={params:Promise.resolve({id:'album'})}
const post=async(body:unknown)=>{const res=await POST(new Request('http://local',{method:'POST',body:JSON.stringify(body)}),context);if(!res)throw Error('Missing response');return res}
beforeEach(()=>{state.online=false;state.manage=true;state.visual={ai_retouch:{cull_on_upload:true,auto_on_upload:true,enabled:true,preset:'old'}};vi.clearAllMocks();vi.stubEnv('SNAPFLARE_RETOUCH_DISABLED','0');vi.stubEnv('SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK','true')})
it('existing legacy smart and retouch config does not enable basic by default',()=>{
 const cfg=extractProjectAiRetouchConfig(state.visual)
 expect(cfg.basic_screen_on_upload).toBe(false)
 expect(uploadActions(cfg)).toEqual({retouch:true,cull:true})
})
it('basic setting works while Mac offline and AI paused, preserving both smart and retouch',async()=>{
 vi.stubEnv('SNAPFLARE_RETOUCH_DISABLED','1')
 expect((await post({action:'save_basic_screening',enabled:true})).status).toBe(200)
 expect(state.visual.ai_retouch).toEqual({cull_on_upload:true,auto_on_upload:true,enabled:true,preset:'old',basic_screen_on_upload:true})
 expect((await post({action:'save_basic_screening',enabled:false})).status).toBe(200)
 expect(state.visual.ai_retouch.cull_on_upload).toBe(true)
 state.manage=false
 expect((await post({action:'save_basic_screening',enabled:true})).status).toBe(403)
})
it('cannot enable smart from offline and generic smart config cannot edit basic',async()=>{
 state.visual.ai_retouch.cull_on_upload=false
 expect((await post({action:'save_config',config:{cull_on_upload:true}})).status).toBe(409)
 expect(state.update).not.toHaveBeenCalled()
 expect((await post({action:'save_basic_screening',enabled:true})).status).toBe(200)
 state.online=true
 expect((await post({action:'save_config',config:{cull_on_upload:true,basic_screen_on_upload:false}})).status).toBe(200)
 expect(state.visual.ai_retouch.basic_screen_on_upload).toBe(true)
 expect(state.visual.ai_retouch.cull_on_upload).toBe(true)
})
it('never exposes private review data without explicit admin flag',()=>{
 const row={global_photo_id:'a',latest_thumb_file:{exif:{quality_precheck:{version:1,exposure:'nearly_black',detail:'not_evaluated'}}}}
 expect(mapRowToPhoto(row).basicScreen).toBeUndefined()
 expect(mapRowToPhoto(row,true).basicScreen).toEqual({exposure:'nearly_black',detail:'not_evaluated'})
})

it('an AI-derived thumbnail retains source review, but a new camera source cannot inherit it',()=>{
 const row={global_photo_id:'a',first_thumb_file:{exif:{quality_precheck:{version:2,exposure:'none',detail:'very_low_detail'}}},latest_thumb_file:{exif:{}},latest_display_file:{processing_meta:{derived_from:'ai_retouch'}}}
 expect(mapRowToPhoto(row,true).basicScreen?.detail).toBe('very_low_detail')
 expect(mapRowToPhoto({...row,latest_display_file:{processing_meta:{source:'camera-overwrite'}}},true).basicScreen).toBeUndefined()
})
