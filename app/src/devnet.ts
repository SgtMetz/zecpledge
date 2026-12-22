/** Controls that only exist on `npm run devnet`. */
async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/devnet/${path}`, { method: 'POST', body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result as T
}

export async function payOnDevnet(address: string, zats: bigint): Promise<string> {
  return (await post<{ txid: string }>('pay', { address, zats: String(zats) })).txid
}

export async function warpDevnet(to: number): Promise<void> {
  await post('warp', { to })
}
