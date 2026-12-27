import type { Firestore } from "firebase-admin/firestore"
import { Hono } from "hono"
import { getDraft } from "./drafts.js"
import type { McpUrls } from "./server.js"

/** Songs that AIs write, and the entrance for the AIs */
export const createMcpRoutes = (db: Firestore, urls: McpUrls) => {
  let mcpFetch: ReturnType<typeof load> | null = null
  const load = async () => {
    // Loaded with the first use, so that the other routes start as fast as
    // before
    const { createMcpFetch } = await import("./server.js")
    return createMcpFetch(db, urls)
  }

  return (
    new Hono()
      .all("/mcp", async (c) => {
        mcpFetch ??= load()
        return (await mcpFetch)(c.req.raw)
      })
      // The name is only for the address, where the editor finds the title
      .get("/drafts/:id/:name", async (c) => {
        const song = await getDraft(db, c.req.param("id"))
        if (song === null) {
          return c.json({ error: "Draft not found" }, 404)
        }
        const { songToMidi } = await import("./toMidi.js")
        return c.body(new Uint8Array(songToMidi(song)), 200, {
          "Content-Type": "audio/midi",
          // A draft never changes
          "Cache-Control": "public, max-age=86400",
        })
      })
  )
}
