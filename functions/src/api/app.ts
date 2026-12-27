import { zValidator } from "@hono/zod-validator"
import type { Auth } from "firebase-admin/auth"
import type { Firestore } from "firebase-admin/firestore"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { createMiddleware } from "hono/factory"
import { HTTPException } from "hono/http-exception"
import { z } from "zod"
import { isAdmin } from "./admin/admins.js"
import { appConfig } from "./config.js"
import { type ClientLoader, createClientLoader } from "./connections/clients.js"
import { endConnection, listConnections } from "./connections/connections.js"
import {
  accessRequestSchema,
  allowRequest,
  createOAuthRoutes,
  describeRequest,
} from "./connections/oauth.js"
import { createMcpRoutes } from "./mcp/route.js"
import type { McpUrls } from "./mcp/server.js"
import { loadMidiFile, MAX_MIDI_BYTES } from "./midi/midi.js"
import {
  deleteReports,
  listReportedSongs,
  reportSchema,
  reportSong,
} from "./reports/reports.js"
import { isReviewOpen, signInForReview } from "./review/review.js"
import { decodeCursor } from "./songs/cursor.js"
import { detailsSchema, saveDetails, tagSchema } from "./songs/details.js"
import { searchPublicSongs } from "./songs/search.js"
import { createSitemapRoute } from "./songs/sitemap.js"
import {
  countPlay,
  createSong,
  deleteSong,
  getSong,
  getSongContent,
  hideSong,
  listPopularSongs,
  listPopularSongsOfMonth,
  listPublicSongs,
  listSongsOfUser,
  listSongsWithTag,
  publishSong,
  unhideSong,
  unpublishSong,
  updateSong,
} from "./songs/songs.js"
import {
  listVersions,
  renameVersion,
  saveVersion,
  versionMidi,
} from "./songs/versions.js"
import {
  deleteUser,
  getUser,
  profileSchema,
  saveProfile,
} from "./users/users.js"

export interface Services {
  db: Firestore
  auth: Pick<Auth, "verifyIdToken" | "deleteUser" | "createCustomToken">
  /** Sends notices to Discord. Tests replace it. */
  post?: typeof fetch
  urls: McpUrls
  /** Loads what AI apps say about themselves. Tests replace it. */
  loadClient?: ClientLoader
}

interface Viewer {
  id: string
  /** The name of the account, not of the profile */
  name: string
}

const getViewer = async (
  auth: Pick<Auth, "verifyIdToken">,
  header: string | undefined,
) => {
  const token = header?.match(/^Bearer (.+)$/)?.[1]
  if (token === undefined) {
    return null
  }
  try {
    const { uid, name } = await auth.verifyIdToken(token)
    return { id: uid, name: typeof name === "string" ? name : "" }
  } catch {
    throw new HTTPException(401, { message: "Invalid ID token" })
  }
}

/** Sets viewer to the person who signed in, or to null without a token */
const viewer = (auth: Services["auth"]) =>
  createMiddleware<{ Variables: { viewer: Viewer | null } }>(
    async (c, next) => {
      c.set("viewer", await getViewer(auth, c.req.header("Authorization")))
      await next()
    },
  )

/** Like viewer, for routes that need someone to be signed in */
const signedIn = (auth: Services["auth"]) =>
  createMiddleware<{ Variables: { viewer: Viewer } }>(async (c, next) => {
    const viewer = await getViewer(auth, c.req.header("Authorization"))
    if (viewer === null) {
      throw new HTTPException(401, { message: "Sign in first" })
    }
    c.set("viewer", viewer)
    await next()
  })

/** After signedIn, for routes that only administrators may use */
const admin = (db: Firestore) =>
  createMiddleware<{ Variables: { viewer: Viewer } }>(async (c, next) => {
    if (!(await isAdmin(db, c.var.viewer.id))) {
      throw new HTTPException(403, { message: "Only for administrators" })
    }
    await next()
  })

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

const publicListQuerySchema = listQuerySchema.extend({
  sort: z.enum(["newest", "popular", "popular-month"]).default("newest"),
  q: z.string().trim().max(100).default(""),
  tag: tagSchema.optional(),
})

const publicListQuery = zValidator(
  "query",
  publicListQuerySchema,
  (result, c) =>
    result.success
      ? undefined
      : c.json({ error: z.prettifyError(result.error) }, 400),
)

const listQuery = zValidator("query", listQuerySchema, (result, c) =>
  result.success
    ? undefined
    : c.json({ error: z.prettifyError(result.error) }, 400),
)

const profileJson = zValidator("json", profileSchema, (result, c) =>
  result.success
    ? undefined
    : c.json({ error: z.prettifyError(result.error) }, 400),
)

const reportJson = zValidator("json", reportSchema, (result, c) =>
  result.success
    ? undefined
    : c.json({ error: z.prettifyError(result.error) }, 400),
)

const detailsJson = zValidator("json", detailsSchema, (result, c) =>
  result.success
    ? undefined
    : c.json({ error: z.prettifyError(result.error) }, 400),
)

const versionLabel = z.string().trim().min(1).max(100)
const songForm = zValidator(
  "form",
  z.object({
    name: z.string().max(1000),
    midi: z.file(),
    /** Only for PUT, see updateSong */
    ifUpdatedAt: z.string().optional(),
    label: versionLabel.optional(),
  }),
  (result, c) =>
    result.success
      ? undefined
      : c.json({ error: z.prettifyError(result.error) }, 400),
)

const readContent = async ({ name, midi }: { name: string; midi: File }) => {
  if (midi.size > MAX_MIDI_BYTES) {
    throw new HTTPException(413, { message: "The song is too large" })
  }
  return { name, midi: await midi.bytes() }
}

const accessRequestQuery = zValidator(
  "query",
  accessRequestSchema,
  (result, c) =>
    result.success
      ? undefined
      : c.json({ error: z.prettifyError(result.error) }, 400),
)

const reviewSignInJson = zValidator(
  "json",
  z.object({ password: z.string().max(200) }),
  (result, c) =>
    result.success ? undefined : c.json({ error: "Wrong password" }, 403),
)

const accessRequestJson = zValidator(
  "json",
  accessRequestSchema,
  (result, c) =>
    result.success
      ? undefined
      : c.json({ error: z.prettifyError(result.error) }, 400),
)

const midiQuery = zValidator(
  "query",
  z.object({ url: z.url({ protocol: /^https?$/ }) }),
  (result, c) =>
    result.success
      ? undefined
      : c.json({ error: z.prettifyError(result.error) }, 400),
)

// Routes are chained so that the client can infer them from AppType
export const createApp = ({
  db,
  auth,
  post = fetch,
  urls,
  loadClient = createClientLoader(),
}: Services) =>
  new Hono()
    // People are recognized by a token and not by a cookie, so a page of another
    // origin gains nothing by calling this
    .use(
      cors({
        origin: "*",
        maxAge: 86400,
        exposeHeaders: ["Song-Updated-At", "WWW-Authenticate"],
      }),
    )
    .use("/songs/*", async (c, next) => {
      if (/%2f/i.test(c.req.path)) return c.json({ error: "Invalid ID" }, 400)
      await next()
    })
    .get("/songs/:id/versions", signedIn(auth), async (c) => {
      const versions = await listVersions(
        db,
        c.req.param("id"),
        c.var.viewer.id,
      )
      return versions
        ? c.json({ versions }, 200)
        : c.json({ error: "Song not found" }, 404)
    })
    .post("/songs/:id/versions", signedIn(auth), songForm, async (c) => {
      const form = c.req.valid("form")
      const saved = await saveVersion(
        db,
        c.req.param("id"),
        c.var.viewer.id,
        await readContent(form),
        form.label ?? null,
      )
      return saved
        ? c.body(null, 204)
        : c.json({ error: "Song not found" }, 404)
    })
    .put(
      "/songs/:id/versions/:version",
      signedIn(auth),
      zValidator("json", z.object({ label: versionLabel })),
      async (c) => {
        const { id, version } = c.req.param()
        return (await renameVersion(
          db,
          id,
          c.var.viewer.id,
          version,
          c.req.valid("json").label,
        ))
          ? c.body(null, 204)
          : c.json({ error: "Version not found" }, 404)
      },
    )
    .get("/songs/:id/versions/:version", signedIn(auth), async (c) => {
      const { id, version } = c.req.param()
      const data = await versionMidi(db, id, c.var.viewer.id, version)
      return data
        ? c.body(new Uint8Array(data), 200, {
            "Content-Type": "audio/midi",
            "Cache-Control": "private, no-store",
          })
        : c.json({ error: "Version not found" }, 404)
    })
    .get("/songs", publicListQuery, async (c) => {
      const { limit, cursor = null, sort, q, tag } = c.req.valid("query")
      const page = { limit, cursor }
      if (q !== "") {
        return c.json(await searchPublicSongs(db, q, page), 200)
      }
      if (tag !== undefined) {
        return c.json(await listSongsWithTag(db, tag, page), 200)
      }
      switch (sort) {
        case "newest":
          return c.json(await listPublicSongs(db, page), 200)
        case "popular":
          return c.json(await listPopularSongs(db, page), 200)
        case "popular-month":
          return c.json(await listPopularSongsOfMonth(db, page), 200)
      }
    })
    .get("/songs/:id", viewer(auth), async (c) => {
      const song = await getSong(
        db,
        c.req.param("id"),
        c.var.viewer?.id ?? null,
      )
      if (song === null) {
        // Also for songs that are private, so that they can not be found out
        return c.json({ error: "Song not found" }, 404)
      }
      return c.json(song, 200)
    })
    .get("/songs/:id/midi", viewer(auth), async (c) => {
      const content = await getSongContent(
        db,
        c.req.param("id"),
        c.var.viewer?.id ?? null,
      )
      if (content === null) {
        return c.json({ error: "Song not found" }, 404)
      }
      return c.body(new Uint8Array(content.midi), 200, {
        "Content-Type": "audio/midi",
        // The version, for ifUpdatedAt
        "Song-Updated-At": content.updatedAt,
      })
    })
    .post("/songs/:id/plays", async (c) =>
      (await countPlay(db, c.req.param("id")))
        ? c.body(null, 204)
        : c.json({ error: "Song not found" }, 404),
    )
    .post("/songs", signedIn(auth), songForm, async (c) => {
      const content = await readContent(c.req.valid("form"))
      return c.json(await createSong(db, c.var.viewer.id, content), 201)
    })
    .put("/songs/:id", signedIn(auth), songForm, async (c) => {
      const content = await readContent(c.req.valid("form"))
      const saved = await updateSong(
        db,
        c.req.param("id"),
        c.var.viewer.id,
        content,
        c.req.valid("form").ifUpdatedAt,
      )
      switch (saved) {
        case false:
          return c.json({ error: "Song not found" }, 404)
        case "changed":
          return c.json({ error: "The song was changed in the meantime" }, 409)
        default:
          return c.json(saved, 200)
      }
    })
    .put("/songs/:id/details", signedIn(auth), detailsJson, async (c) => {
      const details = c.req.valid("json")
      return (await saveDetails(
        db,
        c.req.param("id"),
        c.var.viewer.id,
        details,
      ))
        ? c.json(details, 200)
        : c.json({ error: "Song not found" }, 404)
    })
    .delete("/songs/:id", signedIn(auth), async (c) => {
      const id = c.req.param("id")
      if (!(await deleteSong(db, id, c.var.viewer.id))) {
        return c.json({ error: "Song not found" }, 404)
      }
      await deleteReports(db, id)
      return c.body(null, 204)
    })
    .post("/songs/:id/publish", signedIn(auth), async (c) => {
      switch (await publishSong(db, c.req.param("id"), c.var.viewer)) {
        case true:
          return c.body(null, 204)
        case false:
          return c.json({ error: "Song not found" }, 404)
        case "hidden":
          return c.json(
            { error: "This song was taken down and can not be published" },
            403,
          )
      }
    })
    .post("/songs/:id/unpublish", signedIn(auth), async (c) =>
      (await unpublishSong(db, c.req.param("id"), c.var.viewer.id))
        ? c.body(null, 204)
        : c.json({ error: "Song not found" }, 404),
    )
    // Needs an account, so that nobody can fill the list with reports
    .post("/songs/:id/reports", signedIn(auth), reportJson, async (c) =>
      (await reportSong(
        db,
        c.req.param("id"),
        c.var.viewer.id,
        c.req.valid("json"),
        post,
      ))
        ? c.body(null, 204)
        : c.json({ error: "Song not found" }, 404),
    )
    // Nothing is wrong with the song
    .delete("/songs/:id/reports", signedIn(auth), admin(db), async (c) => {
      await deleteReports(db, c.req.param("id"))
      return c.body(null, 204)
    })
    .post("/songs/:id/hide", signedIn(auth), admin(db), async (c) => {
      const id = c.req.param("id")
      if (!(await hideSong(db, id))) {
        return c.json({ error: "Song not found" }, 404)
      }
      await deleteReports(db, id)
      return c.body(null, 204)
    })
    .post("/songs/:id/unhide", signedIn(auth), admin(db), async (c) =>
      (await unhideSong(db, c.req.param("id")))
        ? c.body(null, 204)
        : c.json({ error: "Song not found" }, 404),
    )
    .get("/reports", signedIn(auth), admin(db), async (c) =>
      c.json({ songs: await listReportedSongs(db) }, 200),
    )
    // What search engines should know about. The community pages ask for it.
    .route("/sitemap", createSitemapRoute(db))
    .get("/config", (c) => c.json(appConfig, 200))
    // A MIDI file of another site
    .get("/midi", midiQuery, async (c) => {
      const { url } = c.req.valid("query")
      try {
        const file = await loadMidiFile(db, url)
        return c.body(new Uint8Array(file.get("data")), 200, {
          "Content-Type": "audio/midi",
        })
      } catch (e) {
        console.error(`Failed to load ${url}`, e)
        return c.json({ error: "Failed to load the MIDI file" }, 502)
      }
    })
    .get("/users/:id", viewer(auth), async (c) => {
      const id = c.req.param("id")
      const user = await getUser(db, id)
      if (user !== null) {
        return c.json(user, 200)
      }
      const { viewer } = c.var
      if (viewer?.id === id) {
        // The profile is saved when the person edits it for the first time
        return c.json({ id, name: viewer.name, bio: "" }, 200)
      }
      return c.json({ error: "User not found" }, 404)
    })
    .get("/users/:id/songs", listQuery, viewer(auth), async (c) => {
      const { limit, cursor = null } = c.req.valid("query")
      const viewerId = c.var.viewer?.id ?? null
      return c.json(
        await listSongsOfUser(db, c.req.param("id"), viewerId, {
          limit,
          cursor,
        }),
        200,
      )
    })
    .put("/profile", signedIn(auth), profileJson, async (c) =>
      c.json(await saveProfile(db, c.var.viewer.id, c.req.valid("json")), 200),
    )
    .get("/account", signedIn(auth), async (c) =>
      c.json({ isAdmin: await isAdmin(db, c.var.viewer.id) }, 200),
    )
    .delete("/account", signedIn(auth), async (c) => {
      await deleteUser(db, auth, c.var.viewer.id)
      return c.body(null, 204)
    })
    // The AI apps that the person allowed to work with their songs
    .get("/connections", signedIn(auth), async (c) =>
      c.json({ connections: await listConnections(db, c.var.viewer.id) }, 200),
    )
    .delete("/connections/:id", signedIn(auth), async (c) =>
      (await endConnection(db, c.req.param("id"), c.var.viewer.id))
        ? c.body(null, 204)
        : c.json({ error: "Connection not found" }, 404),
    )
    // For the page that asks the person
    .get("/access-requests", accessRequestQuery, async (c) => {
      const request = c.req.valid("query")
      const description = await describeRequest(urls, loadClient, request)
      return description === null
        ? c.json({ error: "Unknown app" }, 400)
        : c.json(
            { ...description, hasReviewSignIn: await isReviewOpen(db) },
            200,
          )
    })
    .post("/access-requests", signedIn(auth), accessRequestJson, async (c) => {
      const request = c.req.valid("json")
      const url = await allowRequest(
        db,
        urls,
        loadClient,
        c.var.viewer.id,
        request,
      )
      return url === null
        ? c.json({ error: "Unknown app" }, 400)
        : c.json({ url }, 201)
    })
    .post("/review-sign-in", reviewSignInJson, async (c) => {
      const { password } = c.req.valid("json")
      const token = await signInForReview(db, auth, password)
      return token === null
        ? c.json({ error: "Wrong password" }, 403)
        : c.json({ token }, 201)
    })
    // Not in the types of the client, because only AI apps call them
    .route("/", createOAuthRoutes(db, urls) as Hono)
    .route("/", createMcpRoutes(db, urls))

// Written as a function so that the declaration spells the routes out, without
// the types of firebase-admin, which the client can not see
const createAppForTypes = () => createApp(undefined as never)
export type AppType = ReturnType<typeof createAppForTypes>
