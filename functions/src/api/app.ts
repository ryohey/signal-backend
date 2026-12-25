import { zValidator } from "@hono/zod-validator"
import type { Auth } from "firebase-admin/auth"
import type { Firestore } from "firebase-admin/firestore"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { createMiddleware } from "hono/factory"
import { HTTPException } from "hono/http-exception"
import { z } from "zod"
import { decodeCursor } from "./songs/cursor.js"
import { getSong, getSongMidi, listPublicSongs } from "./songs/songs.js"

export interface Services {
  db: Firestore
  auth: Pick<Auth, "verifyIdToken">
}

/** Sets viewerId to the person who signed in, or to null without a token */
const viewer = (auth: Services["auth"]) =>
  createMiddleware<{ Variables: { viewerId: string | null } }>(
    async (c, next) => {
      const token = c.req.header("Authorization")?.match(/^Bearer (.+)$/)?.[1]
      if (token === undefined) {
        c.set("viewerId", null)
      } else {
        try {
          c.set("viewerId", (await auth.verifyIdToken(token)).uid)
        } catch {
          throw new HTTPException(401, { message: "Invalid ID token" })
        }
      }
      await next()
    },
  )

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z
    .string()
    .transform((value, ctx) => {
      const cursor = decodeCursor(value)
      if (cursor === null) {
        ctx.addIssue({ code: "custom", message: "Invalid cursor" })
        return z.NEVER
      }
      return cursor
    })
    .optional(),
})

const listQuery = zValidator("query", listQuerySchema, (result, c) =>
  result.success
    ? undefined
    : c.json({ error: z.prettifyError(result.error) }, 400),
)

// Routes are chained so that the client can infer them from AppType
export const createApp = ({ db, auth }: Services) =>
  new Hono()
    // People are recognized by a token and not by a cookie, so a page of another
    // origin gains nothing by calling this
    .use(cors({ origin: "*", maxAge: 86400 }))
    .get("/songs", listQuery, async (c) => {
      const { limit, cursor = null } = c.req.valid("query")
      return c.json(await listPublicSongs(db, { limit, cursor }), 200)
    })
    .get("/songs/:id", viewer(auth), async (c) => {
      const song = await getSong(db, c.req.param("id"), c.var.viewerId)
      if (song === null) {
        // Also for songs that are private, so that they can not be found out
        return c.json({ error: "Song not found" }, 404)
      }
      return c.json(song, 200)
    })
    .get("/songs/:id/midi", viewer(auth), async (c) => {
      const midi = await getSongMidi(db, c.req.param("id"), c.var.viewerId)
      if (midi === null) {
        return c.json({ error: "Song not found" }, 404)
      }
      return c.body(new Uint8Array(midi), 200, { "Content-Type": "audio/midi" })
    })

// Written as a function so that the declaration spells the routes out, without
// the types of firebase-admin, which the client can not see
const createAppForTypes = () => createApp(undefined as never)
export type AppType = ReturnType<typeof createAppForTypes>
