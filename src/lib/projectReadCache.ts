type Stamp = { updated_at: string | null }
type Version = { count: number; latest: string | null }

const invalidators = new Set<(key: string) => void>()

export function invalidateProjectReadCaches(key: string) {
  for (const fn of invalidators) fn(key)
}

export function versionOf(rows: Stamp[]): Version {
  let latest: string | null = null
  for (const row of rows) {
    // All timestamps are returned by PostgREST in the same timezone. Keep
    // sub-millisecond precision and handle whole seconds without a fraction.
    if (row.updated_at && (!latest || row.updated_at > latest)) latest = row.updated_at
  }
  return {count: rows.length, latest}
}

// Only called after project authorization. Never store responses, cookies,
// viewer marks, sharing settings, or image bytes. Expiry is not extended on hits.
export function projectReadCache<T extends {photos: Stamp[]}>(ttl=60_000, now=Date.now) {
  const entries = new Map<string,{until:number; version:Version; data:T}>()
  const pending = new Map<string,Promise<T>>()
  const invalidate = (key: string) => { entries.delete(key) }
  invalidators.add(invalidate)
  const read = async function read(key:string, revision:()=>Promise<Version>, load:()=>Promise<T>, fresh=false) {
    const current = pending.get(key)
    if(current && !fresh) return current
    const start=now()
    for(const [k,v] of entries) if(v.until<=start) entries.delete(k)
    const previous=entries.get(key)
    const work=async()=>{
      if(previous && !fresh){
        const live=await revision()
        if(live.count===previous.version.count && live.latest===previous.version.latest) return previous.data
      }
      entries.delete(key)
      const data=await load()
      if(pending.get(key)===request && data.photos.length<=1500 && JSON.stringify(data).length<=2_000_000){
        if(entries.size>=12)entries.delete(entries.keys().next().value!)
        const item={until:start+ttl,version:versionOf(data.photos),data}
        entries.set(key,item)
        setTimeout(()=>{if(entries.get(key)===item)entries.delete(key)},ttl).unref()
      }
      return data
    }
    const request:Promise<T>=Promise.resolve().then(work)
    pending.set(key,request)
    try{return await request}finally{if(pending.get(key)===request)pending.delete(key)}
  }
  return Object.assign(read, { invalidate })
}
