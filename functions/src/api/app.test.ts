import { deleteApp, initializeApp } from "firebase-admin/app"
import type { DecodedIdToken } from "firebase-admin/auth"
import { getFirestore, Timestamp } from "firebase-admin/firestore"
import { hc } from "hono/client"
import { afterAll, beforeEach, expect, test } from "vitest"
import { type AppType, createApp } from "./app.js"
import { createSitemapLoader } from "./songs/sitemap.js"
import { createSharedSong } from "./songs/songs.js"

// Runs against the Firestore emulator, see the test script
const firebase = initializeApp({ projectId: "demo-signal" })
const db = getFirestore(firebase)
const deletedAccounts: string[] = []
const posts: { url: string; body: string }[] = []
let postStatus = 204
const app = createApp({
  db,
  urls: {
    api: "https://api.test/api",
    editor: "https://signal.test/edit",
    connect: "https://signal.test/connect",
    issuer: "https://signal.test",
  },
  post: async (url, init) => {
    posts.push({ url: String(url), body: String(init?.body) })
    if (postStatus === 0) {
      throw new Error("No connection")
    }
    return new Response(null, { status: postStatus })
  },
  // The token of a person is "token-" and their ID
  auth: {
    verifyIdToken: async (token) => {
      const uid = token.match(/^token-(.+)$/)?.[1]
      if (uid === undefined) {
        throw new Error("Invalid token")
      }
      return { uid, name: `Account of ${uid}` } as unknown as DecodedIdToken
    },
    deleteUser: async (uid) => {
      deletedAccounts.push(uid)
    },
    createCustomToken: async (uid) => `sign-in-${uid}`,
  },
})
const api = hc<AppType>("http://localhost", {
  fetch: async (input: string | URL | Request, init?: RequestInit) =>
    app.request(input instanceof URL ? input.href : input, init),
})
const as = (userId: string) => ({
  headers: { Authorization: `Bearer token-${userId}` },
})

const midi = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 255])

const addSong = async (
  id: string,
  { songData = {}, ...song }: Record<string, unknown> = {},
) => {
  const isPublic = song.isPublic ?? true
  const userId = song.userId ?? "alice"
  await db
    .doc(`songData/${id}-data`)
    .set({ userId, isPublic, data: midi, ...(songData as object) })
  await db.doc(`songs/${id}`).set({
    name: id,
    userId,
    isPublic,
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(2000),
    publishedAt: Timestamp.fromMillis(3000),
    user: { name: "Alice", bio: "" },
    dataRef: db.doc(`songData/${id}-data`),
    ...song,
  })
}

const addAdmin = () => db.doc("admins/admin").set({})

const report = (
  id: string,
  userId: string,
  json: { reason: "copyright" | "spam"; comment?: string } = {
    reason: "copyright",
  },
) => api.songs[":id"].reports.$post({ param: { id }, json }, as(userId))

const listReports = async () => {
  const res = await api.reports.$get({}, as("admin"))
  if (res.status !== 200) {
    throw new Error(`Unexpected status ${res.status}`)
  }
  return (await res.json()).songs.map(({ song, reports }) => ({
    id: song.id,
    reports: reports.map(({ reason, comment }) => `${reason}: ${comment}`),
  }))
}

const list = async (
  query: Parameters<typeof api.songs.$get>[0]["query"] = {},
) => {
  const res = await api.songs.$get({ query })
  if (res.status !== 200) {
    throw new Error(`Unexpected status ${res.status}`)
  }
  return res.json()
}

beforeEach(async () => {
  posts.length = 0
  postStatus = 204

  deletedAccounts.length = 0
  await db.recursiveDelete(db.collection("songs"))
  await db.recursiveDelete(db.collection("songData"))
  await db.recursiveDelete(db.collection("users"))
  await db.recursiveDelete(db.collection("reports"))
  await db.recursiveDelete(db.collection("admins"))
  await db.recursiveDelete(db.collection("searchIndex"))
})

afterAll(() => deleteApp(firebase))

test("lists published songs, newest first", async () => {
  await addSong("old", { publishedAt: Timestamp.fromMillis(1) })
  await addSong("new", { publishedAt: Timestamp.fromMillis(2), playCount: 5 })
  await addSong("private", { isPublic: false, publishedAt: null })

  const { songs, nextCursor } = await list()
  expect(songs.map((s) => s.id)).toEqual(["new", "old"])
  expect(nextCursor).toBeNull()
  expect(songs[0]).toEqual({
    id: "new",
    name: "new",
    createdAt: "1970-01-01T00:00:01.000Z",
    updatedAt: "1970-01-01T00:00:02.000Z",
    publishedAt: "1970-01-01T00:00:00.002Z",
    isPublic: true,
    isHidden: false,
    playCount: 5,
    description: "",
    tags: [],
    author: { id: "alice", name: "Alice" },
  })
})

test("pages reach every song once, also when published at the same time", async () => {
  for (const id of ["a", "b", "c", "d", "e"]) {
    await addSong(id)
  }
  const ids: string[] = []
  let cursor: string | null = null
  do {
    const page = await list({ limit: "2", ...(cursor && { cursor }) })
    ids.push(...page.songs.map((s) => s.id))
    cursor = page.nextCursor
  } while (cursor !== null)
  expect(ids).toEqual(["e", "d", "c", "b", "a"])
})

test("a broken song does not break the list", async () => {
  await addSong("good")
  await addSong("broken", { name: 1 })
  expect((await list()).songs.map((s) => s.id)).toEqual(["good"])
})

test.each(["nonsense", "W10", "WzEsMSwiYS9iIl0"])(
  "rejects the cursor %s",
  async (cursor) => {
    const res = await api.songs.$get({ query: { cursor } })
    expect(res.status).toBe(400)
  },
)

test("anyone can open a published song and its MIDI", async () => {
  await addSong("song")
  const param = { id: "song" }
  expect((await api.songs[":id"].$get({ param })).status).toBe(200)
  const res = await api.songs[":id"].midi.$get({ param })
  expect(res.headers.get("Content-Type")).toBe("audio/midi")
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(midi)
})

test("only the owner can open a private song and its MIDI", async () => {
  await addSong("song", { isPublic: false, publishedAt: null })
  const param = { id: "song" }
  for (const route of [api.songs[":id"], api.songs[":id"].midi]) {
    expect((await route.$get({ param })).status).toBe(404)
    expect((await route.$get({ param }, as("bob"))).status).toBe(404)
    expect((await route.$get({ param }, as("alice"))).status).toBe(200)
  }
})

test("a published song does not give away the private data of others", async () => {
  await addSong("secret", { isPublic: false })
  await addSong("bait", {
    userId: "bob",
    dataRef: db.doc("songData/secret-data"),
  })
  await addSong("elsewhere", {
    userId: "bob",
    dataRef: db.doc("songs/secret"),
  })
  for (const id of ["bait", "elsewhere"]) {
    const res = await api.songs[":id"].midi.$get({ param: { id } }, as("bob"))
    expect(res.status).toBe(404)
  }
})

test("rejects an invalid token, and an unknown song", async () => {
  await addSong("song")
  const bad = await api.songs[":id"].$get(
    { param: { id: "song" } },
    { headers: { Authorization: "Bearer nope" } },
  )
  expect(bad.status).toBe(401)
  const missing = await api.songs[":id"].$get({ param: { id: "missing" } })
  expect(missing.status).toBe(404)
})

test("counts plays of published songs only", async () => {
  await addSong("song")
  await addSong("private", { isPublic: false, playCount: 0 })
  const play = (id: string) => api.songs[":id"].plays.$post({ param: { id } })
  expect((await play("song")).status).toBe(204)
  expect((await play("song")).status).toBe(204)
  expect((await play("private")).status).toBe(404)
  expect((await play("missing")).status).toBe(404)
  expect((await db.doc("songs/song").get()).get("playCount")).toBe(2)
  expect((await db.doc("songs/private").get()).get("playCount")).toBe(0)
  expect((await db.doc("songs/missing").get()).exists).toBe(false)
})

test("lists the songs of one person, with private ones only for them", async () => {
  const at = (ms: number) => Timestamp.fromMillis(ms)
  await addSong("first", { publishedAt: at(1), updatedAt: at(9) })
  await addSong("second", { publishedAt: at(2), updatedAt: at(8) })
  await addSong("draft", {
    isPublic: false,
    publishedAt: null,
    updatedAt: at(10),
  })
  await addSong("of-bob", { userId: "bob" })

  const listOf = async (
    query: { limit?: string; cursor?: string },
    options?: ReturnType<typeof as>,
  ) => {
    const res = await api.users[":id"].songs.$get(
      { param: { id: "alice" }, query },
      options,
    )
    if (res.status !== 200) {
      throw new Error(`Unexpected status ${res.status}`)
    }
    const { songs, nextCursor } = await res.json()
    return { ids: songs.map((s) => s.id), nextCursor }
  }
  expect((await listOf({})).ids).toEqual(["second", "first"])
  expect((await listOf({}, as("bob"))).ids).toEqual(["second", "first"])
  const mine = await listOf({ limit: "2" }, as("alice"))
  expect(mine.ids).toEqual(["draft", "first"])
  const rest = await listOf({ cursor: mine.nextCursor ?? "" }, as("alice"))
  expect(rest).toEqual({ ids: ["second"], nextCursor: null })
})

test("shows a profile, and the name of the account before there is one", async () => {
  await db.doc("users/alice").set({ name: "Alice", bio: "Hi", secret: 1 })
  const get = async (id: string, options?: ReturnType<typeof as>) => {
    const res = await api.users[":id"].$get({ param: { id } }, options)
    return [res.status, await res.json()]
  }
  expect(await get("alice")).toEqual([
    200,
    { id: "alice", name: "Alice", bio: "Hi" },
  ])
  expect((await get("bob"))[0]).toBe(404)
  expect((await get("bob", as("alice")))[0]).toBe(404)
  expect(await get("bob", as("bob"))).toEqual([
    200,
    { id: "bob", name: "Account of bob", bio: "" },
  ])
})

test("saves the profile of the person who signed in, also in their songs", async () => {
  await addSong("mine")
  await addSong("of-bob", { userId: "bob", user: { name: "Bob" } })
  const createdAt = Timestamp.fromMillis(5)
  await db.doc("users/alice").set({ name: "Alice", bio: "", createdAt })

  const json = { name: " Alice B. ", bio: "New" }
  const res = await api.profile.$put({ json }, as("alice"))
  expect(res.status).toBe(200)
  const user = (await db.doc("users/alice").get()).data()
  expect(user).toMatchObject({ name: "Alice B.", bio: "New", createdAt })
  expect((await db.doc("songs/mine").get()).get("user")).toEqual(user)
  expect((await db.doc("songs/of-bob").get()).get("user.name")).toBe("Bob")

  // Someone without a profile
  await api.profile.$put({ json }, as("carol"))
  const carol = (await db.doc("users/carol").get()).data()
  expect(carol?.createdAt).toEqual(carol?.updatedAt)
})

test("does not save a profile without an account or a name", async () => {
  const json = { name: "Alice", bio: "" }
  expect((await api.profile.$put({ json })).status).toBe(401)
  const empty = { json: { name: "  ", bio: "" } }
  expect((await api.profile.$put(empty, as("alice"))).status).toBe(400)
  expect((await db.doc("users/alice").get()).exists).toBe(false)
})

const form = (name: string, bytes = midi) => ({
  name,
  midi: new File([bytes], "song.mid"),
})

const create = async (userId: string, name = "song") => {
  const res = await api.songs.$post({ form: form(name) }, as(userId))
  if (res.status !== 201) {
    throw new Error(`Unexpected status ${res.status}`)
  }
  return (await res.json()).id
}

const midiOf = async (id: string, userId: string) => {
  const res = await api.songs[":id"].midi.$get({ param: { id } }, as(userId))
  return res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : null
}

test("a new song is private, and can be saved again", async () => {
  const id = await create("alice")
  const param = { id }
  expect((await api.songs[":id"].$get({ param })).status).toBe(404)
  expect(await midiOf(id, "alice")).toEqual(midi)

  const before = (await db.doc(`songs/${id}`).get()).data()
  const changed = new Uint8Array([...midi, 128])
  const res = await api.songs[":id"].$put(
    { param, form: form("new name", changed) },
    as("alice"),
  )
  expect(res.status).toBe(200)
  expect(await midiOf(id, "alice")).toEqual(changed)
  const after = (await db.doc(`songs/${id}`).get()).data()
  expect(after?.name).toBe("new name")
  expect(after?.dataRef.path).toBe(before?.dataRef.path)
  expect(after?.createdAt).toEqual(before?.createdAt)
  expect(after?.updatedAt.valueOf() > before?.updatedAt.valueOf()).toBe(true)
})

test("publishes a song with its author, and takes it back", async () => {
  const id = await create("alice")
  const param = { id }
  expect(
    (await api.songs[":id"].publish.$post({ param }, as("alice"))).status,
  ).toBe(204)
  expect((await list()).songs).toMatchObject([
    { id, author: { id: "alice", name: "Account of alice" } },
  ])
  expect(await midiOf(id, "bob")).toEqual(midi)
  // Others can open the page of the author now
  const page = await api.users[":id"].$get({ param: { id: "alice" } })
  expect(page.status).toBe(200)

  expect(
    (await api.songs[":id"].unpublish.$post({ param }, as("alice"))).status,
  ).toBe(204)
  expect((await list()).songs).toEqual([])
  expect(await midiOf(id, "bob")).toBeNull()
})

test("publishes with the profile the author wrote", async () => {
  const profile = { name: "DJ Alice", bio: "Hi" }
  await db.doc("users/alice").set(profile)
  const id = await create("alice")
  await api.songs[":id"].publish.$post({ param: { id } }, as("alice"))
  expect((await db.doc(`songs/${id}`).get()).get("user")).toEqual(profile)
  expect((await db.doc("users/alice").get()).data()).toEqual(profile)
})

test("deletes a song with its data, also when the data is gone", async () => {
  const param = { id: await create("alice") }
  const remove = () => api.songs[":id"].$delete({ param }, as("alice"))
  expect((await remove()).status).toBe(204)
  expect((await remove()).status).toBe(404)
  expect((await db.collection("songData").get()).empty).toBe(true)

  await addSong("no-data")
  await db.doc("songData/no-data-data").delete()
  param.id = "no-data"
  expect((await remove()).status).toBe(204)
})

test("nobody else can change a song, also when it is published", async () => {
  await addSong("song")
  // A song of Bob that points to the data of Alice
  await addSong("bait", {
    userId: "bob",
    dataRef: db.doc("songData/song-data"),
  })
  const read = async () => [
    (await db.doc("songs/song").get()).data(),
    (await db.doc("songData/song-data").get()).data(),
  ]
  const before = await read()

  const change = async (id: string, options?: ReturnType<typeof as>) => {
    const song = api.songs[":id"]
    const param = { id }
    const responses = [
      await song.$put({ param, form: form("x") }, options),
      await song.publish.$post({ param }, options),
      await song.unpublish.$post({ param }, options),
      await song.$delete({ param }, options),
    ]
    return responses.map((res) => res.status)
  }
  expect(await change("song")).toEqual([401, 401, 401, 401])
  expect(await change("song", as("bob"))).toEqual([404, 404, 404, 404])
  expect(await change("bait", as("bob"))).toEqual([404, 404, 204, 204])
  expect(await read()).toEqual(before)
  expect((await api.songs.$post({ form: form("x") })).status).toBe(401)
})

test("keeps songs that fit into a document, and refuses larger ones", async () => {
  const post = (bytes: number) =>
    api.songs.$post({ form: form("big", new Uint8Array(bytes)) }, as("alice"))
  expect((await post(1024 * 1024 - 4096)).status).toBe(201)
  expect((await post(1024 * 1024 - 4095)).status).toBe(413)
})

test("deletes an account with everything that belongs to it", async () => {
  await addSong("mine")
  await addSong("of-bob", { userId: "bob" })
  await db.doc("users/alice").set({ name: "Alice" })
  await report("of-bob", "alice")
  expect((await api.account.$delete()).status).toBe(401)
  expect((await api.account.$delete({}, as("alice"))).status).toBe(204)
  for (const path of [
    "users/alice",
    "songs/mine",
    "songData/mine-data",
    "reports/of-bob_alice",
  ]) {
    expect((await db.doc(path).get()).exists).toBe(false)
  }
  expect((await db.doc("songs/of-bob").get()).exists).toBe(true)
  expect(deletedAccounts).toEqual(["alice"])
})

test("only loads MIDI files from web addresses", async () => {
  for (const url of ["file:///etc/passwd", "data:,x", "x"]) {
    expect((await api.midi.$get({ query: { url } })).status).toBe(400)
  }
})

test("tells apps their settings, without an account", async () => {
  const res = await api.config.$get()
  expect((await res.json()).desktop.minimumVersion).toMatch(/^\d+\.\d+\.\d+$/)
})

test("tells who is an administrator", async () => {
  await addAdmin()
  const isAdmin = async (userId: string) =>
    (await api.account.$get({}, as(userId))).json()
  expect(await isAdmin("admin")).toEqual({ isAdmin: true })
  expect(await isAdmin("alice")).toEqual({ isAdmin: false })
  expect((await api.account.$get()).status).toBe(401)
})

test("collects one report per person and song", async () => {
  await addAdmin()
  await addSong("a")
  await addSong("b")
  await addSong("private", { isPublic: false, publishedAt: null })

  const param = { id: "a" }
  const json = { reason: "copyright" } as const
  expect((await api.songs[":id"].reports.$post({ param, json })).status).toBe(
    401,
  )
  expect((await report("private", "bob")).status).toBe(404)
  expect((await report("unknown", "bob")).status).toBe(404)
  expect((await report("a", "bob")).status).toBe(204)
  expect((await report("b", "bob")).status).toBe(204)
  expect((await report("a", "carol", { reason: "spam" })).status).toBe(204)
  const changed = { reason: "copyright", comment: " Mine " } as const
  expect((await report("a", "bob", changed)).status).toBe(204)

  expect(await listReports()).toEqual([
    { id: "a", reports: ["copyright: Mine", "spam: "] },
    { id: "b", reports: ["copyright: "] },
  ])
})

const discordWebhook = "https://discord.com/api/webhooks/1/token"

test("tells administrators about the first report of a song", async () => {
  await db.doc("admins/admin").set({ discordWebhook })
  await db.doc("admins/without").set({})
  await db.doc("admins/wrong").set({ discordWebhook: "https://example.com/" })
  await addSong("a", { name: "[x](https://example.com) @everyone" })

  await report("a", "bob", { reason: "copyright", comment: "**Mine**" })
  expect(posts.map(({ url }) => url)).toEqual([discordWebhook])
  const { embeds, allowed_mentions } = JSON.parse(posts[0]?.body ?? "")
  expect(allowed_mentions).toEqual({ parse: [] })
  expect(embeds[0].url).toBe("https://signalmidi.app/songs/a")
  expect(embeds[0].description).toContain("Someone else's music")
  expect(embeds[0].description).toContain("\\*\\*Mine\\*\\*")
  expect(embeds[0].description).not.toContain("[x](")
  expect(posts[0]?.body).not.toContain("bob")

  // More reports of the same song wait in the list
  await report("a", "bob")
  await report("a", "carol")
  expect(posts).toHaveLength(1)

  // After a decision it starts over
  const param = { id: "a" }
  await api.songs[":id"].reports.$delete({ param }, as("admin"))
  await report("a", "carol")
  expect(posts).toHaveLength(2)
})

test.each([0, 404, 500])(
  "keeps a report when the notice fails with %d",
  async (status) => {
    postStatus = status
    await db.doc("admins/admin").set({ discordWebhook })
    await addSong("a")
    expect((await report("a", "bob")).status).toBe(204)
    expect(posts).toHaveLength(1)
    expect(await listReports()).toHaveLength(1)
  },
)

test("does not take a report without a known reason", async () => {
  await addSong("a")
  const res = await app.request("/songs/a/reports", {
    method: "POST",
    headers: { ...as("bob").headers, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "nonsense" }),
  })
  expect(res.status).toBe(400)
})

test("only administrators see reports and hide songs", async () => {
  await addAdmin()
  await addSong("a")
  await report("a", "bob")
  const param = { id: "a" }
  const song = api.songs[":id"]
  // Also not the owner
  for (const [options, status] of [
    [undefined, 401],
    [as("alice"), 403],
    [as("bob"), 403],
  ] as const) {
    expect((await api.reports.$get({}, options)).status).toBe(status)
    expect((await song.reports.$delete({ param }, options)).status).toBe(status)
    expect((await song.hide.$post({ param }, options)).status).toBe(status)
    expect((await song.unhide.$post({ param }, options)).status).toBe(status)
  }
  expect((await list()).songs).toHaveLength(1)
  expect(await listReports()).toHaveLength(1)

  expect((await song.reports.$delete({ param }, as("admin"))).status).toBe(204)
  expect(await listReports()).toEqual([])
  expect((await list()).songs).toHaveLength(1)
})

test("a hidden song is gone for others until it is shown again", async () => {
  await addAdmin()
  await addSong("a")
  await report("a", "bob")
  const param = { id: "a" }
  const song = api.songs[":id"]
  expect((await song.hide.$post({ param }, as("admin"))).status).toBe(204)

  expect((await list()).songs).toEqual([])
  expect(await listReports()).toEqual([])
  expect((await song.plays.$post({ param })).status).toBe(404)
  for (const route of [song, song.midi]) {
    expect((await route.$get({ param })).status).toBe(404)
    expect((await route.$get({ param }, as("bob"))).status).toBe(404)
    expect((await route.$get({ param }, as("alice"))).status).toBe(200)
    expect((await route.$get({ param }, as("admin"))).status).toBe(200)
  }
  expect(await (await song.$get({ param }, as("alice"))).json()).toMatchObject({
    isPublic: false,
    isHidden: true,
  })
  // Twice does no harm
  expect((await song.hide.$post({ param }, as("admin"))).status).toBe(204)

  expect((await song.unhide.$post({ param }, as("admin"))).status).toBe(204)
  expect((await list()).songs).toMatchObject([
    { id: "a", isHidden: false, publishedAt: "1970-01-01T00:00:03.000Z" },
  ])
  expect((await song.midi.$get({ param })).status).toBe(200)
  expect((await song.unhide.$post({ param }, as("admin"))).status).toBe(404)
})

test("the owner can change and delete a hidden song, but not publish it", async () => {
  await addAdmin()
  await addSong("a")
  const param = { id: "a" }
  const song = api.songs[":id"]
  await song.hide.$post({ param }, as("admin"))

  expect((await song.publish.$post({ param }, as("alice"))).status).toBe(403)
  const form = { name: "changed", midi: new File([midi], "song.mid") }
  expect((await song.$put({ param, form }, as("alice"))).status).toBe(200)
  expect((await list()).songs).toEqual([])

  // Taken back by the owner, so it stays private
  expect((await song.unpublish.$post({ param }, as("alice"))).status).toBe(204)
  expect((await song.unhide.$post({ param }, as("admin"))).status).toBe(204)
  expect((await list()).songs).toEqual([])
  expect((await song.publish.$post({ param }, as("alice"))).status).toBe(204)
  expect((await list()).songs).toHaveLength(1)

  await song.hide.$post({ param }, as("admin"))
  expect((await song.$delete({ param }, as("alice"))).status).toBe(204)
  // firestore.rules look for it, so that nobody uses the ID again
  expect((await db.doc("hiddenSongs/a").get()).exists).toBe(true)
})

interface SongsPage {
  songs: { id: string }[]
  nextCursor: string | null
}

test("broken and future dates do not get into the lists", async () => {
  await addSong("good")
  await Promise.all(
    ["z", null, Timestamp.fromMillis(Date.now() + 1e10)].flatMap(
      (publishedAt, i) =>
        Array.from({ length: 3 }, (_, j) =>
          addSong(`bad${i}${j}`, { publishedAt, tags: ["x"] }),
        ),
    ),
  )
  const ids = async (query: object) => {
    const res = await api.songs.$get({ query: { limit: "2", ...query } })
    expect(res.status).toBe(200)
    const { songs, nextCursor } = (await res.json()) as SongsPage
    expect(nextCursor).toBeNull()
    return songs.map(({ id }) => id)
  }
  expect(await ids({})).toEqual(["good"])
  expect(await ids({ tag: "x" })).toEqual([])
  expect(await ids({ q: "bad" })).toEqual([])
  expect(await ids({ sort: "popular-month" })).toEqual([])
  const res = await api.users[":id"].songs.$get({
    param: { id: "alice" },
    query: {},
  })
  const { songs } = (await res.json()) as SongsPage
  expect(songs.map(({ id }) => id)).toEqual(["good"])
})

test("administrators can not open or hide songs that are just private", async () => {
  await addAdmin()
  await addSong("a", { isPublic: false, publishedAt: null })
  const param = { id: "a" }
  const song = api.songs[":id"]
  expect((await song.$get({ param }, as("admin"))).status).toBe(404)
  expect((await song.midi.$get({ param }, as("admin"))).status).toBe(404)
  expect((await song.hide.$post({ param }, as("admin"))).status).toBe(404)
})

const listIds = async (query: Parameters<typeof list>[0]) =>
  (await list(query)).songs.map(({ id }) => id)

const listAllIds = async (query: Parameters<typeof list>[0]) => {
  const ids: string[] = []
  let cursor: string | null = null
  do {
    const page = await list({ ...query, ...(cursor && { cursor }) })
    ids.push(...page.songs.map(({ id }) => id))
    cursor = page.nextCursor
  } while (cursor !== null)
  return ids
}

test("lists the most played songs first", async () => {
  await addSong("few", { playCount: 1 })
  await addSong("many-a", { playCount: 9 })
  await addSong("many-b", { playCount: 9 })
  await addSong("some", { playCount: 5 })
  await addSong("never-played")
  await addSong("private", { playCount: 99, isPublic: false })

  expect(await listAllIds({ sort: "popular", limit: "2" })).toEqual([
    "many-b",
    "many-a",
    "some",
    "few",
  ])
})

test("lists the most played songs of the last 30 days", async () => {
  const daysAgo = (days: number) => ({
    publishedAt: Timestamp.fromMillis(Date.now() - days * 24 * 3600 * 1000),
  })
  await addSong("old", { playCount: 50, ...daysAgo(31) })
  await addSong("few", { playCount: 1, ...daysAgo(1) })
  await addSong("many", { playCount: 9, ...daysAgo(29) })
  await addSong("never-played", daysAgo(2))
  await addSong("private", {
    playCount: 99,
    isPublic: false,
    ...daysAgo(1),
  })

  expect(await listIds({ sort: "popular-month" })).toEqual([
    "many",
    "few",
    "never-played",
  ])
  expect(await listIds({ sort: "popular-month", limit: "1" })).toEqual(["many"])
})

test("finds songs by words in their name or the name of the author", async () => {
  await addSong("a", { name: "Rondo for CASIO", user: { name: "Bob" } })
  await addSong("b", { name: "Ｃａｓｉｏ demo" })
  await addSong("c", { name: "朝の散歩" })

  expect(await listIds({ q: "casio" })).toEqual(["b", "a"])
  expect(await listIds({ q: " bob  rondo " })).toEqual(["a"])
  expect(await listIds({ q: "散歩" })).toEqual(["c"])
  expect(await listIds({ q: "alice casio" })).toEqual(["b"])
  expect(await listIds({ q: "waltz" })).toEqual([])
  expect(await listIds({ q: "  " })).toEqual(["c", "b", "a"])
})

test("pages through the results of a search", async () => {
  for (const id of ["a", "b", "c", "d", "e"]) {
    await addSong(id, { name: "Etude" })
  }
  await addSong("x")
  expect(await listAllIds({ q: "etude", limit: "2" })).toEqual([
    "e",
    "d",
    "c",
    "b",
    "a",
  ])
})

test("a search finds songs that were published after the last one", async () => {
  await addSong("a", { name: "Etude 1" })
  expect(await listIds({ q: "etude" })).toEqual(["a"])

  await addSong("b", { name: "Etude 2", publishedAt: Timestamp.now() })
  expect(await listIds({ q: "etude" })).toEqual(["b", "a"])

  // Published again
  await db.doc("songs/a").update({ publishedAt: Timestamp.now() })
  expect(await listIds({ q: "etude" })).toEqual(["a", "b"])
})

test("a search and the popular songs leave out what is no longer public", async () => {
  await addAdmin()
  for (const id of ["hidden", "private", "deleted", "public"]) {
    await addSong(id, {
      name: `Etude ${id}`,
      playCount: 1,
      publishedAt: Timestamp.now(),
    })
  }
  expect(await listIds({ q: "etude" })).toHaveLength(4)

  const param = (id: string) => ({ param: { id } })
  await api.songs[":id"].hide.$post(param("hidden"), as("admin"))
  await api.songs[":id"].unpublish.$post(param("private"), as("alice"))
  await api.songs[":id"].$delete(param("deleted"), as("alice"))

  expect(await listIds({ q: "etude" })).toEqual(["public"])
  expect(await listIds({ sort: "popular" })).toEqual(["public"])
  expect(await listIds({ sort: "popular-month" })).toEqual(["public"])
})

test("a search learns new names once its index is a day old", async () => {
  await addSong("a", { name: "Etude" })
  expect(await listIds({ q: "etude" })).toEqual(["a"])
  await db.doc("songs/a").update({ name: "Waltz" })
  expect(await listIds({ q: "waltz" })).toEqual([])

  const dayAgo = Timestamp.fromMillis(Date.now() - 24 * 3600 * 1000)
  await db.doc("searchIndex/songs").update({ createdAt: dayAgo })
  expect(await listIds({ q: "waltz" })).toEqual(["a"])
})

test("rejects an unknown order", async () => {
  const res = await app.request("/songs?sort=loudest")
  expect(res.status).toBe(400)
})

const saveDetails = (
  id: string,
  userId: string,
  json: { description: string; tags: string[] },
) => api.songs[":id"].details.$put({ param: { id }, json }, as(userId))

test("saves the description and the tags of a song, and nothing else", async () => {
  await addSong("a")
  const before = (await db.doc("songs/a").get()).data()
  const res = await saveDetails("a", "alice", {
    description: " For my old keyboard.\n",
    tags: ["#Casio", "ｃａｓｉｏ", " Backing  Track "],
  })
  const details = {
    description: "For my old keyboard.",
    tags: ["casio", "backing track"],
  }
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual(details)
  expect((await db.doc("songs/a").get()).data()).toEqual({
    ...before,
    ...details,
  })
  expect((await list()).songs[0]).toMatchObject(details)
})

test("only the owner can save the details of a song", async () => {
  await addSong("a")
  const details = { description: "x", tags: [] }
  expect((await saveDetails("a", "bob", details)).status).toBe(404)
  expect((await saveDetails("none", "alice", details)).status).toBe(404)
  const res = await app.request("/songs/a/details", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(details),
  })
  expect(res.status).toBe(401)
  expect((await list()).songs[0]).toMatchObject({ description: "", tags: [] })
})

test("saving the details does not show a hidden song again", async () => {
  await addAdmin()
  await addSong("a", { name: "Etude", publishedAt: Timestamp.now() })
  await api.songs[":id"].hide.$post({ param: { id: "a" } }, as("admin"))
  const res = await saveDetails("a", "alice", {
    description: "x",
    tags: ["etude"],
  })
  expect(res.status).toBe(200)
  const param = { id: "a" }
  expect((await api.songs[":id"].$get({ param })).status).toBe(404)
  const publish = await api.songs[":id"].publish.$post({ param }, as("alice"))
  expect(publish.status).toBe(403)
  expect(await listIds({})).toEqual([])
  expect(await listIds({ tag: "etude" })).toEqual([])
  expect(await listIds({ q: "etude" })).toEqual([])
})

test.each([
  { description: "x".repeat(2001), tags: [] },
  { description: "", tags: ["x".repeat(31)] },
  { description: "", tags: [" # "] },
  { description: "", tags: Array.from({ length: 11 }, (_, i) => `tag ${i}`) },
])("rejects details that are too long or empty tags", async (details) => {
  await addSong("a")
  expect((await saveDetails("a", "alice", details)).status).toBe(400)
})

test("lists and finds public songs by tag", async () => {
  await addSong("a", { tags: ["casio", "piano"] })
  await addSong("b", { tags: ["casio"] })
  await addSong("c", { tags: ["casio tone"] })
  await addSong("private", { tags: ["casio"], isPublic: false })

  expect(await listAllIds({ tag: "Casio", limit: "1" })).toEqual(["b", "a"])
  expect(await listIds({ q: "piano casio" })).toEqual(["a"])
})

test("lists the public songs and their authors for search engines", async () => {
  await addAdmin()
  await addSong("old", { publishedAt: Timestamp.fromMillis(3000) })
  await addSong("edited", {
    publishedAt: Timestamp.fromMillis(4000),
    updatedAt: Timestamp.fromMillis(9000),
  })
  await addSong("private", { userId: "bob", isPublic: false })
  await addSong("hidden", { userId: "carol", name: "Secret" })
  await api.songs[":id"].hide.$post({ param: { id: "hidden" } }, as("admin"))

  const res = await api.sitemap.$get()
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    songs: [
      { id: "edited", updatedAt: "1970-01-01T00:00:09.000Z" },
      { id: "old", updatedAt: "1970-01-01T00:00:03.000Z" },
    ],
    users: [{ id: "alice", updatedAt: "1970-01-01T00:00:04.000Z" }],
  })
})

test("reads all songs for search engines at most every ten minutes", async () => {
  let now = 0
  const getSitemap = createSitemapLoader(db, () => now)
  const listIds = async () => (await getSitemap()).songs.map(({ id }) => id)
  await addSong("a")
  expect(await listIds()).toEqual(["a"])

  await db.doc("songs/a").update({ isPublic: false })
  now = 10 * 60 * 1000 - 1
  expect(await listIds()).toEqual(["a"])
  now++
  expect(await listIds()).toEqual([])
})

/** All fields of the song and of its data */
const readDocuments = async (id: string) => {
  const song = await db.doc(`songs/${id}`).get()
  const data = await song.get("dataRef").get()
  return { song: song.data(), data: data.data() }
}

test("only songs without an owner expire, together with their data", async () => {
  const { id: shared } = await createSharedSong(db, { name: "shared", midi })
  const { song, data } = await readDocuments(shared)
  expect(song?.userId).toBe("")
  const days = (song?.expiresAt.toMillis() - Date.now()) / (24 * 60 * 60 * 1000)
  expect(days).toBeCloseTo(30, 1)
  expect(data?.expiresAt).toEqual(song?.expiresAt)

  // Somebody opens it in the editor, and saves and publishes it as their own
  const content = await app.request(`/songs/${shared}/midi`)
  const form = {
    name: "mine",
    midi: new File([new Uint8Array(await content.arrayBuffer())], "song.mid"),
  }
  const res = await api.songs.$post({ form }, as("bob"))
  const { id } = (await res.json()) as { id: string }
  await api.songs[":id"].publish.$post({ param: { id } }, as("bob"))
  await api.songs[":id"].$put({ param: { id }, form }, as("bob"))
  const copy = await readDocuments(id)
  expect(copy.song).toMatchObject({ userId: "bob", isPublic: true })
  expect(copy.data).toMatchObject({ userId: "bob", isPublic: true })
  expect(copy.song).not.toHaveProperty("expiresAt")
  expect(copy.data).not.toHaveProperty("expiresAt")
  expect(await readDocuments(shared)).toEqual({ song, data })
})

test("nobody can change, publish or delete a song without an owner", async () => {
  await addAdmin()
  const { id } = await createSharedSong(db, { name: "shared", midi })
  const before = await readDocuments(id)
  const param = { id }
  const form = { name: "taken", midi: new File([midi], "song.mid") }
  const route = api.songs[":id"]
  for (const user of ["bob", "admin"]) {
    const json = { description: "x", tags: [] }
    const answers = await Promise.all([
      route.$put({ param, form }, as(user)),
      route.details.$put({ param, json }, as(user)),
      route.publish.$post({ param }, as(user)),
      route.unpublish.$post({ param }, as(user)),
      route.$delete({ param }, as(user)),
      report(id, user),
    ])
    expect(answers.map(({ status }) => status)).toEqual(Array(6).fill(404))
  }
  expect((await route.hide.$post({ param }, as("admin"))).status).toBe(404)
  expect((await route.unhide.$post({ param }, as("admin"))).status).toBe(404)
  expect((await route.plays.$post({ param })).status).toBe(404)
  expect(await readDocuments(id)).toEqual(before)
})

test("a song without an owner is in no list", async () => {
  await addSong("public", { playCount: 1, tags: ["piano"] })
  await createSharedSong(db, { name: "public shared", midi })
  for (const query of [
    {},
    { sort: "popular" },
    { sort: "popular-month" },
    { q: "public" },
    { tag: "piano" },
  ] as const) {
    const { songs } = await list(query)
    // The song of the month is from 1970
    const expected =
      "sort" in query && query.sort === "popular-month" ? [] : ["public"]
    expect(songs.map(({ id }) => id)).toEqual(expected)
  }
  const sitemap = await createSitemapLoader(db)()
  expect(sitemap.songs.map(({ id }) => id)).toEqual(["public"])
  expect(sitemap.users.map(({ id }) => id)).toEqual(["alice"])
  const ofNobody = await app.request("/users//songs", as("bob"))
  expect(ofNobody.status).toBe(404)
})

test("a song without an owner outlives the accounts of people", async () => {
  const { id } = await createSharedSong(db, { name: "shared", midi })
  await addSong("own", { userId: "bob" })
  expect((await api.account.$delete({}, as("bob"))).status).toBe(204)
  expect((await db.doc("songs/own").get()).exists).toBe(false)
  expect((await readDocuments(id)).data).toBeDefined()
})

test("private revisions survive manual saves without publishing drafts", async () => {
  await addSong("song")
  const param = { id: "song" }
  const route = api.songs[":id"].versions
  const form = {
    name: "Draft",
    midi: new File([new Uint8Array([1, 2])], "draft.mid"),
  }
  expect((await route.$get({ param })).status).toBe(401)
  expect((await route.$post({ param, form }, as("bob"))).status).toBe(404)
  expect((await route.$post({ param, form }, as("alice"))).status).toBe(204)
  expect((await route.$get({ param }, as("bob"))).status).toBe(404)
  const list = async () => {
    const res = await route.$get({ param }, as("alice"))
    if (res.status !== 200) throw new Error("No history")
    return (await res.json()).versions
  }
  const [draft] = await list()
  if (!draft) throw new Error("No draft")
  expect(draft.kind).toBe("auto")
  const input = { param: { ...param, version: draft.id } }
  const version = route[":version"]
  expect((await version.$get(input, as("bob"))).status).toBe(404)
  expect(
    (await version.$put({ ...input, json: { label: "Demo" } }, as("bob")))
      .status,
  ).toBe(404)
  expect(
    (await version.$put({ ...input, json: { label: "Demo" } }, as("alice")))
      .status,
  ).toBe(204)
  expect(
    new Uint8Array(
      await (await version.$get(input, as("alice"))).arrayBuffer(),
    ),
  ).toEqual(new Uint8Array([1, 2]))
  expect(
    new Uint8Array(
      await (await api.songs[":id"].midi.$get({ param })).arrayBuffer(),
    ),
  ).toEqual(midi)
  expect(
    (await api.songs[":id"].$put({ param, form }, as("alice"))).status,
  ).toBe(200)
  expect((await list()).map((v) => v.label ?? v.name)).toEqual([
    "Draft",
    "Demo",
    "song",
  ])
  expect((await api.songs[":id"].$delete({ param }, as("alice"))).status).toBe(
    204,
  )
  expect(
    (await db.collection("users/alice/songHistories/song/versions").get())
      .empty,
  ).toBe(true)
})
test("rotation keeps named drafts and account deletion removes their files", async () => {
  await addSong("rotate")
  const param = { id: "rotate" }
  const route = api.songs[":id"].versions
  const form = { name: "Test", midi: new File([midi], "version.mid") }
  const owner = as("alice")
  expect(
    (await route.$post({ param, form: { ...form, label: "Keep" } }, owner))
      .status,
  ).toBe(204)
  for (let i = 0; i < 31; i++) {
    expect(
      (await route.$post({ param, form: { ...form, name: String(i) } }, owner))
        .status,
    ).toBe(204)
  }
  const result = await route.$get({ param }, owner)
  if (result.status !== 200) throw new Error("Missing history")
  const { versions } = await result.json()
  expect(versions).toHaveLength(26)
  expect(versions.at(-1)?.label).toBe("Keep")
  expect(versions.some((v) => v.name === "0")).toBe(false)
  const files = db.collection("users/alice/songHistories/rotate/versions")
  expect((await files.get()).size).toBe(26)
  expect((await api.account.$delete({}, owner)).status).toBe(204)
  expect((await files.get()).empty).toBe(true)
}, 30000)
