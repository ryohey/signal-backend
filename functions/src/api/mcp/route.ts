import type { Firestore } from "firebase-admin/firestore"
import { Hono } from "hono"
import { z } from "zod"
import { authenticate, createChallenge } from "../connections/oauth.js"
import { getPreview } from "../songs/previews.js"
import type { McpUrls } from "./server.js"

const messageSchema = z.object({
  method: z.literal("tools/call"),
  params: z.object({
    name: z.string(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  }),
})

/** The calls of tools in a request, which can hold several messages */
const readToolCalls = async (request: Request) => {
  if (request.method !== "POST") {
    return []
  }
  const body: unknown = await request
    .clone()
    .json()
    // The server explains what is wrong with it
    .catch(() => null)
  return [body].flat().flatMap((message) => {
    const { success, data } = messageSchema.safeParse(message)
    return success ? [data.params] : []
  })
}

/** The entrance for AIs, which make songs and change songs */
export const createMcpRoutes = (db: Firestore, urls: McpUrls) => {
  let server: ReturnType<typeof load> | null = null
  const load = async () => {
    // Loaded with the first use, so that the other routes start as fast as
    // before
    const { createMcpFetch, TOOLS_WITH_ACCOUNT } = await import("./server.js")
    return { mcpFetch: await createMcpFetch(db, urls), TOOLS_WITH_ACCOUNT }
  }

  return (
    new Hono()
      .all("/mcp", async (c) => {
        server ??= load()
        const { mcpFetch, TOOLS_WITH_ACCOUNT } = await server
        const viewer = await authenticate(db, c.req.header("Authorization"))

        // The app gets a new token with its refresh token, or asks the person
        const refuse = (description: string) =>
          c.json(
            { error: "invalid_token", error_description: description },
            401,
            {
              "WWW-Authenticate": createChallenge(
                urls,
                "invalid_token",
                description,
              ),
              // Apps that run in a browser can not read it otherwise
              "Access-Control-Expose-Headers": "WWW-Authenticate",
            },
          )
        if (viewer === "invalid") {
          return refuse("The access has expired or was ended")
        }
        if (viewer === null) {
          const calls = await readToolCalls(c.req.raw)
          // Claude and others ask the person to connect after this answer.
          // ChatGPT does it after the answer of the tool, so its call goes on.
          const isRefused = calls.some(
            ({ name, _meta = {} }) =>
              TOOLS_WITH_ACCOUNT.includes(name) &&
              !Object.keys(_meta).some((key) => key.startsWith("openai/")),
          )
          if (isRefused) {
            return refuse("Connect your account of signal")
          }
        }
        return mcpFetch(c.req.raw, viewer?.userId ?? null)
      })
      // Private songs for the player, see songs/previews.ts
      .get("/previews/:id", async (c) => {
        const midi = await getPreview(db, c.req.param("id"))
        return midi === null
          ? c.json({ error: "Song not found" }, 404)
          : c.body(new Uint8Array(midi), 200, { "Content-Type": "audio/midi" })
      })
  )
}
