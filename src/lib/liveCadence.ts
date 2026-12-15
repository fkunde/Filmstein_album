// Pick a delay only after the previous response completes. A failed fetch
// never counts as a change, even if the previous revision is missing.
export function liveCadence(minMs: number, maxMs: number) {
  let previous: string | undefined
  let idle = 0, errors = 0
  return (signature?: string) => {
    if (signature === undefined) {
      errors = Math.min(4, errors + 1)
      return Math.min(120_000, minMs * 2 ** errors)
    }
    errors = 0
    idle = signature !== previous ? 0 : Math.min(12, idle + 1)
    previous = signature
    return Math.min(maxMs, minMs * 2 ** Math.floor(idle / 3))
  }
}

export function sessionGroups(ids: string[]) {
  const groups: string[][] = []
  const unique = [...new Set(ids)]
  for (let i=0; i<unique.length; i+=50) groups.push(unique.slice(i,i+50))
  return groups
}
