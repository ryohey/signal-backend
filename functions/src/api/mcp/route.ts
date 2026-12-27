import type { Firestore } from "firebase-admin/firestore"
import { Hono } from "hono"
import type { McpUrls } from "./server.js"

/** The entrance for AIs, which make songs and change copies of songs */
export const createMcpRoutes = (db: Firestore, urls: McpUrls) => {
  let mcpFetch: ReturnType<typeof load> | null = null
  const load = async () => {
    // Loaded with the first use, so that the other routes start as fast as
    // before
    const { createMcpFetch } = await import("./server.js")
    return createMcpFetch(db, urls)
  }

  return new Hono().all("/mcp", async (c) => {
    mcpFetch ??= load()
    return (await mcpFetch)(c.req.raw)
  })
}
