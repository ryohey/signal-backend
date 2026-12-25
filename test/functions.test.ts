import { deleteApp, initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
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

const deleteAccount = (headers: Record<string, string>) =>
  fetch(`${FUNCTIONS}/deleteAccount`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ data: null }),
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

  expect((await deleteAccount({})).status).toBe(401)
  expect((await deleteAccount(headers)).status).toBe(200)

  for (const path of ["users/erin", "songs/erin", "songData/erin"]) {
    expect((await db.doc(path).get()).exists).toBe(false)
  }
  expect((await db.doc("songs/other").get()).exists).toBe(true)
  await expect(auth.getUser("erin")).rejects.toThrow()
})
