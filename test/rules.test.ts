import { readFile } from "node:fs/promises"
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing"
import { doc, increment, setDoc, updateDoc } from "firebase/firestore"
import { afterAll, beforeAll, describe, it } from "vitest"

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-rules",
    firestore: { rules: await readFile("firestore.rules", "utf8") },
  })
})

afterAll(() => env.cleanup())

const update = async (
  viewer: "owner" | "other" | null,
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
  const context =
    viewer === null
      ? env.unauthenticatedContext()
      : env.authenticatedContext(viewer)
  return updateDoc(doc(context.firestore(), "songs/a"), change)
}

describe("songs", () => {
  it.each([null, "other", "owner"] as const)(
    "lets %s count a play",
    async (viewer) => {
      await assertSucceeds(update(viewer, { playCount: increment(1) }))
      await assertSucceeds(update(viewer, { playCount: increment(1) }, {}))
    },
  )

  it.each([
    [{ playCount: 44 }, { playCount: 42 }],
    [{ playCount: 1 }, { playCount: 42 }],
    [{ playCount: 2 }, {}],
  ])("does not let anyone set the play count: %j", async (change, song) => {
    await assertFails(update(null, change, song))
  })

  it.each([
    { name: "x" },
    { name: "x", playCount: 1 },
    { name: "x", playCount: 43 },
    { userId: "other", playCount: 1 },
  ])("does not let others change a song: %j", async (change) => {
    for (const viewer of [null, "other"] as const) {
      await assertFails(update(viewer, change))
      await assertFails(update(viewer, change, {}))
    }
  })

  it("lets the owner rename and unpublish a song", async () => {
    await assertSucceeds(update("owner", { name: "x" }))
    await assertSucceeds(update("owner", { isPublic: false }))
  })
})
