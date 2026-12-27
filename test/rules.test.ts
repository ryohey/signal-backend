import { readFile } from "node:fs/promises"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore"
import { afterAll, beforeAll, describe, it } from "vitest"

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-rules",
    firestore: { rules: await readFile("firestore.rules", "utf8") },
  })
})

afterAll(() => env.cleanup())

type Viewer = "owner" | "other" | null

const firestoreOf = (viewer: Viewer) =>
  (viewer === null
    ? env.unauthenticatedContext()
    : env.authenticatedContext(viewer)
  ).firestore()

const update = async (
  viewer: Viewer,
  change: object,
  song: object = { playCount: 42 },
) => {
  await env.withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore(), "songs/a"), {
      name: "song",
      userId: "owner",
      isPublic: true,
      createdAt: 1,
      ...song,
    }),
  )
  return updateDoc(doc(firestoreOf(viewer), "songs/a"), change)
}

const others = [null, "other"] as const

describe("songs", () => {
  it.each([
    { playCount: increment(1) },
    { name: "x" },
    { name: "x", playCount: 43 },
    { userId: "other" },
  ])("does not let others change a published song: %j", async (change) => {
    for (const viewer of others) {
      await assertFails(update(viewer, change))
      await assertFails(update(viewer, change, {}))
    }
  })

  it("does not let the owner change the play count", async () => {
    await assertFails(update("owner", { playCount: increment(1) }))
    await assertFails(update("owner", { playCount: 1 }, {}))
  })

  it("lets the owner rename, publish and unpublish a song", async () => {
    await assertSucceeds(update("owner", { name: "x" }))
    await assertSucceeds(update("owner", { isPublic: false }))
    await assertSucceeds(update("owner", { isPublic: true }))
  })

  it("does not let the owner publish a hidden song", async () => {
    const hidden = { isPublic: false, hiddenAt: 5 }
    await assertSucceeds(update("owner", { name: "x" }, hidden))
    await assertSucceeds(update("owner", { isPublic: false }, hidden))
    for (const change of [
      { isPublic: true },
      { hiddenAt: null },
      { hiddenAt: deleteField() },
      { hiddenAt: null, isPublic: true },
    ]) {
      await assertFails(update("owner", change, hidden))
    }
    await assertFails(update("owner", { hiddenAt: 5 }))
  })

  it("lets only the API write the description and the tags", async () => {
    const song = { description: "Calm", tags: ["piano"] }
    await assertSucceeds(update("owner", { name: "x" }, song))
    await assertSucceeds(update("owner", { isPublic: false }, song))
    for (const change of [
      { description: "x" },
      { description: deleteField() },
      { tags: ["x"] },
      { tags: [] },
    ]) {
      await assertFails(update("owner", change, song))
      await assertFails(update("owner", { description: "x" }))
    }
    const add = (id: string, details: object) =>
      setDoc(doc(firestoreOf("owner"), `songs/${id}`), {
        name: "song",
        userId: "owner",
        createdAt: 1,
        ...details,
      })
    await assertSucceeds(add("new-1", {}))
    await assertFails(add("new-2", { description: "x" }))
    await assertFails(add("new-3", { tags: ["x"] }))
  })

  it("lists only the songs of the person who asks", async () => {
    await update("owner", { name: "x" })
    const songsOf = (viewer: Viewer, userId: string) =>
      getDocs(
        query(
          collection(firestoreOf(viewer), "songs"),
          where("userId", "==", userId),
          orderBy("updatedAt", "desc"),
        ),
      )
    const publicSongs = (viewer: Viewer) =>
      getDocs(
        query(
          collection(firestoreOf(viewer), "songs"),
          where("isPublic", "==", true),
        ),
      )

    await assertSucceeds(songsOf("owner", "owner"))
    for (const viewer of others) {
      await assertFails(songsOf(viewer, "owner"))
      await assertFails(publicSongs(viewer))
    }
  })
})

describe("reading a document", () => {
  it.each([
    ["songs/a", { userId: "owner", isPublic: true }],
    ["songData/a", { userId: "owner", isPublic: true }],
    ["users/owner", { name: "Owner" }],
  ])("only lets the owner read %s", async (path, data) => {
    await env.withSecurityRulesDisabled((context) =>
      setDoc(doc(context.firestore(), path), data),
    )

    await assertSucceeds(getDoc(doc(firestoreOf("owner"), path)))
    for (const viewer of others) {
      await assertFails(getDoc(doc(firestoreOf(viewer), path)))
    }
  })

  it.each([
    "admins/other",
    "reports/a_other",
    "connections/a",
    "oauthTokens/a",
    "previews/a",
    "settings/review",
  ])("keeps %s to the API", async (path) => {
    await env.withSecurityRulesDisabled((context) =>
      setDoc(doc(context.firestore(), path), { userId: "other" }),
    )
    const ref = doc(firestoreOf("other"), path)
    await assertFails(getDoc(ref))
    await assertFails(setDoc(ref, { userId: "other" }))
  })

  it("lets a new account look for its profile", async () => {
    await assertSucceeds(getDoc(doc(firestoreOf("other"), "users/other")))
  })

  it("lets everyone read an imported MIDI file", async () => {
    await assertSucceeds(getDoc(doc(firestoreOf(null), "midis/a")))
  })
})

// Songs that an AI made. Only the function `api` writes and reads them.
describe.each(["songs/shared", "songData/shared"])(
  "%s without an owner",
  (path) => {
    const viewers = [null, "other"] as const

    it("can not be read, changed, taken over or deleted", async () => {
      await env.withSecurityRulesDisabled((context) =>
        setDoc(doc(context.firestore(), path), { userId: "", createdAt: 1 }),
      )
      for (const viewer of viewers) {
        const ref = doc(firestoreOf(viewer), path)
        await assertFails(getDoc(ref))
        await assertFails(updateDoc(ref, { isPublic: true }))
        await assertFails(updateDoc(ref, { userId: "other" }))
        await assertFails(setDoc(ref, { userId: "other", createdAt: 1 }))
        await assertFails(deleteDoc(ref))
      }
    })

    it("can not be made", async () => {
      const [name = ""] = path.split("/")
      for (const viewer of viewers) {
        const songs = collection(firestoreOf(viewer), name)
        await assertFails(setDoc(doc(songs), { userId: "", createdAt: 1 }))
        await assertFails(getDocs(query(songs, where("userId", "==", ""))))
      }
    })
  },
)
