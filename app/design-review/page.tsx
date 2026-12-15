import {notFound} from 'next/navigation'
import {headers} from 'next/headers'
import Preview from './Preview'

export default async function ReviewPage(){
  if(process.env.NODE_ENV!=="development" || !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test((await headers()).get('host')??''))notFound()
  return <Preview/>
}
