/** Preserve input ordering and isolate failures while bounding analysis concurrency. */
export async function analyzeUploadBatch<T, R>(items: readonly T[], analyze: (item:T) => Promise<R>, concurrency = 3): Promise<Array<{ok:true; value:R}|{ok:false; error:string}>> {
  const results: Array<{ok:true; value:R}|{ok:false; error:string}> = new Array(items.length)
  let cursor=0
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(cursor<items.length) {
      const index=cursor++
      try { results[index]={ok:true,value:await analyze(items[index])} }
      catch { results[index]={ok:false,error:'Analysis unavailable'} }
    }
  }))
  return results
}
