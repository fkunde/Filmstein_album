import { collectMedia } from '../src/lib/mediaGc'
import { runMediaWorker } from '../src/lib/uploadDirectWorker'
const stop = new AbortController()
const abort = () => stop.abort()
const signals = ['SIGINT','SIGTERM'] as const
for (const name of signals) process.once(name, abort)
const args=process.argv.slice(2)
const command=args.includes('--gc') ? collectMedia(args,stop.signal)
  : args.every(x=>x==='--once') ? runMediaWorker(stop.signal, args.includes('--once'))
  : Promise.reject(Error('Unknown worker command'))
command.finally(() => {
  for (const name of signals) process.off(name, abort)
}).then(result => {
  console.info('media worker:', result)
  if (result === 'busy') process.exitCode = 1
}).catch(() => {
  console.error('Media worker stopped: check private database, disk and object storage configuration')
  process.exitCode = 1
})
