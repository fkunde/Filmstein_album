declare module "exif-parser" {
  interface Parser {
    enableSimpleValues(value:boolean):Parser
    parse():{tags:{DateTimeOriginal?:string}}
  }
  const parser:{create:(buffer:Buffer)=>Parser}
  export default parser
}
