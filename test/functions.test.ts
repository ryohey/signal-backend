import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { deleteApp, initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { afterAll, expect, it, vi } from "vitest"

// Runs against the functions in their emulator, as built by the test script
const PROJECT = "demo-signal"
const FUNCTIONS = `http://127.0.0.1:5101/${PROJECT}/us-central1`

const app = initializeApp({ projectId: PROJECT }, "functions-test")
const db = getFirestore(app)
const auth = getAuth(app)

afterAll(() => deleteApp(app))

const signIn = async (uid: string) => {
  const res = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=any`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: await auth.createCustomToken(uid),
        returnSecureToken: true,
      }),
    },
  )
  const { idToken } = (await res.json()) as { idToken: string }
  return { Authorization: `Bearer ${idToken}` }
}

const call = (
  name: string,
  data: unknown = null,
  headers: Record<string, string> = {},
) =>
  fetch(`${FUNCTIONS}/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ data }),
  })

it("serves the API, also to pages of other origins", async () => {
  const res = await fetch(`${FUNCTIONS}/api/songs`, {
    headers: { Origin: "http://localhost:3000" },
  })
  expect(res.status).toBe(200)
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*")
})

it("recognizes the owner of a private song by the ID token", async () => {
  const now = new Date()
  await db.doc("songs/private").set({
    name: "private",
    userId: "carol",
    isPublic: false,
    createdAt: now,
    updatedAt: now,
  })
  const url = `${FUNCTIONS}/api/songs/private`
  expect((await fetch(url)).status).toBe(404)
  expect((await fetch(url, { headers: await signIn("carol") })).status).toBe(
    200,
  )
})

it("receives a song as a form", async () => {
  const body = new FormData()
  body.append("name", "sent")
  body.append("midi", new File([new Uint8Array([0, 13, 10, 255])], "song.mid"))
  const res = await fetch(`${FUNCTIONS}/api/songs`, {
    method: "POST",
    headers: await signIn("grace"),
    body,
  })
  expect(res.status).toBe(201)
  const { id } = (await res.json()) as { id: string }
  const song = await db.doc(`songs/${id}`).get()
  expect(song.data()).toMatchObject({ name: "sent", userId: "grace" })
  expect((await song.get("dataRef").get()).get("data")).toEqual(
    Buffer.from([0, 13, 10, 255]),
  )
})

it("copies a changed profile to the songs of the author", async () => {
  await db.doc("songs/copied").set({ userId: "dave", user: { name: "Dave" } })
  await db.doc("users/dave").set({ name: "Dave" })
  await db.doc("users/dave").update({ name: "David" })
  await vi.waitFor(
    async () =>
      expect((await db.doc("songs/copied").get()).get("user.name")).toBe(
        "David",
      ),
    { timeout: 10000, interval: 100 },
  )
})

it("deletes an account with everything that belongs to it", async () => {
  const headers = await signIn("erin")
  await db.doc("users/erin").set({ name: "Erin" })
  await db.doc("songs/erin").set({ userId: "erin" })
  await db.doc("songData/erin").set({ userId: "erin" })
  await db.doc("songs/other").set({ userId: "frank" })

  expect((await call("deleteAccount")).status).toBe(401)
  expect((await call("deleteAccount", null, headers)).status).toBe(200)

  for (const path of ["users/erin", "songs/erin", "songData/erin"]) {
    expect((await db.doc(path).get()).exists).toBe(false)
  }
  expect((await db.doc("songs/other").get()).exists).toBe(true)
  await expect(auth.getUser("erin")).rejects.toThrow()
})

it("stores a MIDI file from another site once, and refuses other files", async () => {
  const midi = Buffer.from(
    "MThd\0\0\0\x06\0\0\0\x01\x01\xe0MTrk\0\0\0\x04\0\xff\x2f\0",
    "latin1",
  )
  const server = createServer((req, res) =>
    res.end(req.url === "/song.mid" ? midi : "not a MIDI file"),
  ).listen(0, "127.0.0.1")
  await vi.waitFor(() => expect(server.listening).toBe(true))
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  try {
    const store = async (path: string) => {
      const res = await call("storeMidiFile", { midiFileUrl: site + path })
      const body = (await res.json()) as { result?: { docId: string } }
      return { status: res.status, docId: body.result?.docId }
    }
    const first = await store("/song.mid")
    expect(first.status).toBe(200)
    expect((await db.doc(`midis/${first.docId}`).get()).get("data")).toEqual(
      midi,
    )
    expect(await store("/song.mid")).toEqual(first)

    // Every use keeps it for another 30 days, also files from before that
    const ref = db.doc(`midis/${first.docId}`)
    const daysLeft = async () =>
      ((await ref.get()).get("expiresAt").toMillis() - Date.now()) / 86400000
    expect(await daysLeft()).toBeCloseTo(30, 1)
    for (const expiresAt of [new Date(), FieldValue.delete()]) {
      await ref.update({ expiresAt })
      expect(await store("/song.mid")).toEqual(first)
      expect(await daysLeft()).toBeCloseTo(30, 1)
    }

    expect((await store("/page.html")).status).toBe(500)
    for (const midiFileUrl of [
      "http://169.254.169.254/",
      "http://[::1]/",
      "file:///etc/hosts",
    ]) {
      const res = await call("storeMidiFile", { midiFileUrl })
      expect(res.status).toBe(500)
    }

    const load = (path: string) =>
      fetch(`${FUNCTIONS}/api/midi?url=${encodeURIComponent(site + path)}`)
    const loaded = await load("/song.mid")
    expect(Buffer.from(await loaded.arrayBuffer())).toEqual(midi)
    expect((await load("/page.html")).status).toBe(502)
  } finally {
    server.close()
  }
})
