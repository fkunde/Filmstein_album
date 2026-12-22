// Runtime launcher for both the existing Next layout and CI standalone artifacts.
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const server = path.join(process.cwd(), '.next', 'standalone', 'server.js')
if (!fs.existsSync(server)) {
  const next = require.resolve('next/dist/bin/next')
  process.argv = [process.execPath, next, 'start', ...args]
  require(next)
} else {
  let hostname = '127.0.0.1'
  let port = '3000'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--hostname' && args[i + 1]) hostname = args[++i]
    else if (args[i] === '--port' && args[i + 1]) port = args[++i]
    else throw new Error('Unsupported server argument')
  }
  if (hostname !== '127.0.0.1' || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('Invalid internal listener')
  process.env.HOSTNAME = hostname
  process.env.PORT = port
  require(server)
}
