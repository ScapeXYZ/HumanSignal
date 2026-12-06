import { setTimeout } from "node:timers/promises"
import { SelfAgent } from "@selfxyz/agent-sdk"

export function createSignedFetch(privateKey: string, transport: typeof fetch = fetch): typeof fetch {
  const agent = new SelfAgent({ privateKey, network: "mainnet" })
  let lastTimestamp = 0
  let signing = Promise.resolve()

  return async (input, init) => {
    const request = new Request(input, init)
    const bytes = await request.clone().arrayBuffer()
    const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)

    // Serialize signing, while allowing the HTTP calls themselves to run concurrently.
    const signature = signing.then(async () => {
      while (Date.now() <= lastTimestamp) await setTimeout(1)
      const headers = await agent.signRequest(request.method, request.url, body)
      lastTimestamp = Number(headers["x-self-agent-timestamp"])
      return headers
    })
    signing = signature.then(() => undefined, () => undefined)
    const headers = new Headers(request.headers)
    for (const [name, value] of Object.entries(await signature)) headers.set(name, value)
    return transport(request, { headers, redirect: "error", signal: AbortSignal.timeout(240_000) })
  }
}
