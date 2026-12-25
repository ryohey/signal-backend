import { deleteApp, initializeApp } from "firebase-admin/app"
import type { DecodedIdToken } from "firebase-admin/auth"
import { getFirestore, Timestamp } from "firebase-admin/firestore"
import { hc } from "hono/client"
import { afterAll, beforeEach, expect, test } from "vitest"
import { type AppType, createApp } from "./app.js"

// Runs against the Firestore emulator, see the test script
const firebase = initializeApp({ projectId: "demo-signal" })
const db = getFirestore(firebase)
const app = createApp({
  db,
  // The token of a person is "token-" and their ID
  auth: {
    verifyIdToken: async (token) => {
      const uid = token.match(/^token-(.+)$/)?.[1]
      if (uid === undefined) {
        throw new Error("Invalid token")
      }
      return { uid } as DecodedIdToken
    },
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

const list = async (query: { limit?: string; cursor?: string } = {}) => {
  const res = await api.songs.$get({ query })
  if (res.status !== 200) {
    throw new Error(`Unexpected status ${res.status}`)
  }
  return res.json()
}

beforeEach(async () => {
  await db.recursiveDelete(db.collection("songs"))
  await db.recursiveDelete(db.collection("songData"))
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
    playCount: 5,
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
