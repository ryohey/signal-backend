import { readFile } from "node:fs/promises"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import {
  collection,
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

  it("lets a new account look for its profile", async () => {
    await assertSucceeds(getDoc(doc(firestoreOf("other"), "users/other")))
  })

  it("lets everyone read an imported MIDI file", async () => {
    await assertSucceeds(getDoc(doc(firestoreOf(null), "midis/a")))
  })
})
