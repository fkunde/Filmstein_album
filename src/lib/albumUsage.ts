type FileSize = { file_size_bytes?: unknown; branch_type?: unknown }

type AlbumBytes = {
  uploadedBytes: number
  estimatedStoredBytes: number
  unknownSizeFileCount: number
}

export type AlbumUsageRow = AlbumBytes & {
  albumId: string
  creatorId: string
}

export function emptyAlbumUsage(): AlbumBytes {
  return { uploadedBytes: 0, estimatedStoredBytes: 0, unknownSizeFileCount: 0 }
}

export function addAlbumFiles(total: AlbumBytes, files: readonly FileSize[]) {
  for (const file of files) {
    const bytes = file.file_size_bytes
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
      total.unknownSizeFileCount++
      continue
    }

    // Human-uploaded originals, RAWs and retained original-branch edits.
    if (file.branch_type === 'original' || file.branch_type === 'raw') total.uploadedBytes += bytes
    // Also counts registered display, thumb and AI derivative media for cost estimation.
    total.estimatedStoredBytes += bytes
  }
}

export function buildOwnerUsage(ownerId: string, rows: readonly AlbumUsageRow[]) {
  const total = emptyAlbumUsage()
  const albums: Array<AlbumBytes & { albumId: string }> = []
  for (const { creatorId, albumId, ...usage } of rows) {
    if (creatorId !== ownerId) continue
    albums.push({ albumId, ...usage })
    total.uploadedBytes += usage.uploadedBytes
    total.estimatedStoredBytes += usage.estimatedStoredBytes
    total.unknownSizeFileCount += usage.unknownSizeFileCount
  }
  albums.sort((a, b) => a.albumId.localeCompare(b.albumId))
  return { albumCount: albums.length, ...total, albums }
}
