import type { Auth } from "firebase-admin/auth"
import { type Firestore, Timestamp } from "firebase-admin/firestore"
import { z } from "zod"
import { getHiddenSongRef } from "../songs/songs.js"

export interface User {
  id: string
  name: string
  bio: string
}

const userSchema = z.object({
  name: z.string(),
  bio: z.string().nullish(),
})

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  bio: z.string().trim().max(2000),
})

export const getUser = async (
  db: Firestore,
  id: string,
): Promise<User | null> => {
  const doc = await db.collection("users").doc(id).get()
  if (!doc.exists) {
    return null
  }
  const result = userSchema.safeParse(doc.data())
  if (!result.success) {
    console.error(`Unexpected user ${id}: ${result.error.message}`)
    return null
  }
  return { id, name: result.data.name, bio: result.data.bio ?? "" }
}

/** Creates the profile when the person has none yet */
export const saveProfile = async (
  db: Firestore,
  id: string,
  { name, bio }: z.output<typeof profileSchema>,
): Promise<User> => {
  const ref = db.collection("users").doc(id)
  const updatedAt = Timestamp.now()
  const user = await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(ref)
    const createdAt = doc.get("createdAt") ?? updatedAt
    const user = { name, bio, createdAt, updatedAt }
    transaction.set(ref, user, { merge: true })
    return user
  })
  await copyToSongs(db, id, user)
  return { id, name, bio }
}

/**
 * Deletes everything that belongs to a person. The account goes last, so that
 * this can be repeated when something before it failed.
 */
export const deleteUser = async (
  db: Firestore,
  auth: Pick<Auth, "deleteUser">,
  id: string,
) => {
  const snapshots = await Promise.all(
    [
      "songs",
      "songData",
      "reports",
      "previews",
      "connections",
      "oauthTokens",
    ].map((name) =>
      db.collection(name).where("userId", "==", id).select("hiddenAt").get(),
    ),
  )
  const hiddenSongs = snapshots
    .flatMap(({ docs }) => docs)
    .filter((doc) => doc.get("hiddenAt") != null)
  const refs = [
    ...snapshots.flatMap(({ docs }) => docs.map(({ ref }) => ref)),
    db.collection("users").doc(id),
  ]
  const writer = db.bulkWriter()
  const deletions = Promise.all([
    ...hiddenSongs.map((doc) => writer.set(getHiddenSongRef(db, doc.id), {})),
    ...refs.map((ref) => writer.delete(ref)),
  ])
  await Promise.all([deletions, writer.close()])

  await db.recursiveDelete(
    db.collection("users").doc(id).collection("songHistories"),
  )
  await auth.deleteUser(id)
}

// Songs hold a copy of the profile of their author. syncUserToSongs does the
// same for editors that write the profile themselves.
const copyToSongs = async (db: Firestore, userId: string, user: object) => {
  const { docs } = await db
    .collection("songs")
    .where("userId", "==", userId)
    .select()
    .get()
  const writer = db.bulkWriter()
  const writes = docs.map(({ ref }) =>
    writer.update(ref, { user }).catch((e) => {
      // Deleted in the meantime
      if (e.code !== NOT_FOUND) {
        throw e
      }
    }),
  )
  await Promise.all([...writes, writer.close()])
}

const NOT_FOUND = 5
