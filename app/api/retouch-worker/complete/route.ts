import {workerRequest} from '@/lib/aiWorkerRequest'
export function POST(req:Request){return workerRequest(req,false)}
