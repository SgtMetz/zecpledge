import type { IncomingMessage } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createServer, type Plugin } from 'vite'
import { World } from './world.ts'

/** Both chains, the contracts and the web app, on this machine. */

const DAY = 86400
const CHAIN_ID = 31337
const BNB_PORT = 8545
const ZCASH_PORT = 18232
const WEB_PORT = Number(process.env.PORT ?? 5173)

// Start in the past: a loan runs for weeks, and Zcash refuses blocks from the future.
const world = await World.start({
  time: Math.floor(Date.now() / 1000) - 180 * DAY,
  bnbPort: BNB_PORT,
  zcashPort: ZCASH_PORT,
  chainId: CHAIN_ID,
})

// The page only reads final blocks, so bury the deployment.
await world.bnb.mine({ blocks: 3 })

/** Mining and moving the clock take turns, so block times only go up. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task)
  queue = result.catch(() => {})
  return result
}

const controls: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
  pay: async ({ address, zats }) => ({ txid: await world.zcash.pay(String(address), BigInt(String(zats))) }),
  warp: async ({ to }) => {
    if (typeof to !== 'number' || to <= (await world.now())) throw new Error('The clock only moves forward')
    if (to > Date.now() / 1000) throw new Error('The devnet clock has caught up with today. Restart it to run more loans.')
    await world.warp(to)
    await world.bnb.mine({ blocks: 3 })
    return {}
  },
}

const plugin: Plugin = {
  name: 'zecpledge-devnet',
  configureServer(server) {
    server.middlewares.use('/devnet', (req, res, next) => {
      const control = controls[(req.url ?? '').slice(1)]
      if (req.method !== 'POST' || !control) return next()
      readJson(req)
        .then((body) => inTurn(() => control(body)))
        .then(
          (result) => res.end(JSON.stringify(result)),
          (error: Error) => {
            res.statusCode = 400
            res.end(JSON.stringify({ error: error.message }))
          },
        )
    })
  },
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = ''
  for await (const chunk of req) text += chunk
  return JSON.parse(text)
}

const proxy = (port: number) => ({ target: `http://127.0.0.1:${port}`, rewrite: () => '/' })
process.env.VITE_DEVNET = JSON.stringify({ chainId: CHAIN_ID, desk: world.desk })
const web = await createServer({
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  plugins: [plugin],
  server: {
    host: '127.0.0.1',
    port: WEB_PORT,
    strictPort: true,
    proxy: { '/devnet/bnb': proxy(BNB_PORT), '/devnet/zcash': proxy(ZCASH_PORT) },
  },
})
await web.listen()

const mining = setInterval(() => {
  void inTurn(async () => {
    await world.bnb.mine({ blocks: 1 })
    await world.zcash.mine(1, await world.now())
  }).catch((error: Error) => console.error(error.message))
}, 2000)

console.log(
  `\n  ZecPledge devnet: http://localhost:${WEB_PORT}\n  Both chains are private, start 180 days ago and vanish when you press Ctrl+C.\n`,
)

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (stopping) return
    stopping = true
    clearInterval(mining)
    await queue
    await Promise.all([web.close(), world.stop()])
    process.exit(0)
  })
}
