/** Persisted watermarked preview is reusable only for the current enabled configuration. */
export function canUsePersistedClientPreview(enabled:boolean,currentSignature:string,storedSignature:unknown):boolean {
  return enabled && currentSignature.length>0 && typeof storedSignature==='string' && storedSignature===currentSignature
}
