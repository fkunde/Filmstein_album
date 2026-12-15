import parser from "exif-parser"

// Keep the camera's wall time when the EXIF field has no time zone.
export function cameraDate(buffer:Buffer){
  try{
    const value=parser.create(buffer).enableSimpleValues(false).parse().tags.DateTimeOriginal
    const match=value?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})/)
    if(!match)return
    const date=match[1]+"-"+match[2]+"-"+match[3]+"T"+match[4]
    if(Number.isFinite(Date.parse(date)))return date
  }catch{return}
}
