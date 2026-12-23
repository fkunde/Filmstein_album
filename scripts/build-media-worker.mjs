import { build } from 'esbuild'
import { resolve } from 'node:path'
await build({ entryPoints:['scripts/media-worker.ts'], bundle:true, platform:'node', target:'node20',
  outfile:'dist/media-worker.cjs', format:'cjs', external:['pg','sharp','@aws-sdk/client-s3'],
  alias:{ 'server-only':resolve('node_modules/next/dist/compiled/server-only/empty.js') } })
