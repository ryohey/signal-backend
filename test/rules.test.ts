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
  serverTimestamp,
  setDoc,
  Timestamp,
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

// What released editors write
const newSong = (userId: string) => ({
  name: "song",
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  dataRef: doc(firestoreOf("owner"), "songData/a"),
  userId,
})
const profile = () => ({
  name: "Owner",
  bio: "",
  createdAt: Timestamp.now(),
  updatedAt: Timestamp.now(),
})

describe("songs", () => {
  it("lets released editors save, publish and unpublish a song", async () => {
    const ref = doc(firestoreOf("owner"), "songs/editor")
    await assertSucceeds(setDoc(ref, newSong("owner")))
    await assertSucceeds(
      updateDoc(ref, { name: "x", updatedAt: serverTimestamp() }),
    )
    await assertSucceeds(
      updateDoc(ref, {
        isPublic: true,
        publishedAt: serverTimestamp(),
        user: { id: "owner", ...profile() },
      }),
    )
    await assertSucceeds(updateDoc(ref, { name: "y" }))
    await assertSucceeds(updateDoc(ref, { isPublic: false, publishedAt: null }))
    await assertSucceeds(deleteDoc(ref))
  })

  it.each<object>([
    { publishedAt: "z" },
    { publishedAt: Timestamp.fromMillis(253_000_000_000_000) },
    { publishedAt: deleteField() },
    { updatedAt: "z" },
    { createdAt: 2 },
    { name: "x".repeat(1001) },
    { name: 1 },
    { name: deleteField() },
    { isPublic: "yes" },
    { user: { name: "x".repeat(1001) } },
    { user: { name: "x", more: "x" } },
    { user: { bio: "x" } },
    { user: "x" },
    { expiresAt: Timestamp.now() },
    { other: "x" },
  ])("does not let the owner write %j", async (change) => {
    await assertFails(update("owner", change, { publishedAt: 1, updatedAt: 1 }))
  })

  it.each<object>([
    { isPublic: true },
    { publishedAt: "z" },
    { createdAt: "z" },
    { updatedAt: Timestamp.fromMillis(1) },
    { name: 1 },
    { dataRef: "x" },
    { playCount: 1 },
    { userId: "other" },
  ])("does not let anyone make a song with %j", async (fields) => {
    const ref = doc(collection(firestoreOf("owner"), "songs"))
    await assertFails(setDoc(ref, { ...newSong("owner"), ...fields }))
  })

  it("keeps the ID of a hidden song", async () => {
    await update("owner", { name: "x" }, { isPublic: false, hiddenAt: 5 })
    const ref = doc(firestoreOf("owner"), "songs/a")
    await assertFails(deleteDoc(ref))
    // As the API leaves it
    await env.withSecurityRulesDisabled(async (context) => {
      await deleteDoc(doc(context.firestore(), "songs/a"))
      await setDoc(doc(context.firestore(), "hiddenSongs/a"), {})
    })
    await assertFails(setDoc(ref, newSong("owner")))
  })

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
        ...newSong("owner"),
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
    "hiddenSongs/a",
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

  it("lets everyone read an imported MIDI file, but not list them", async () => {
    await assertSucceeds(getDoc(doc(firestoreOf(null), "midis/a")))
    for (const viewer of ["owner", null] as const) {
      await assertFails(getDocs(collection(firestoreOf(viewer), "midis")))
    }
  })
})

describe("profiles", () => {
  it("lets released editors save a profile", async () => {
    const ref = doc(firestoreOf("owner"), "users/owner")
    await env.withSecurityRulesDisabled((context) =>
      deleteDoc(doc(context.firestore(), "users/owner")),
    )
    await assertSucceeds(setDoc(ref, profile()))
    await assertSucceeds(
      updateDoc(ref, { name: "x", bio: "y", updatedAt: Timestamp.now() }),
    )
    for (const change of [
      { name: "x".repeat(1001) },
      { bio: "x".repeat(10001) },
      { name: 1 },
      { other: "x" },
      { createdAt: Timestamp.fromMillis(1) },
    ]) {
      await assertFails(updateDoc(ref, change))
    }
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
