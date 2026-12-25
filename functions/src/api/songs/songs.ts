import {
  DocumentReference,
  type DocumentSnapshot,
  FieldPath,
  type Firestore,
} from "firebase-admin/firestore"
import { type Cursor, encodeCursor } from "./cursor.js"
import { songDataSchema, songSchema } from "./schema.js"

export interface Song {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  publishedAt: string | null
  isPublic: boolean
  playCount: number
  author: { id: string; name: string | null }
}

const toSong = (doc: DocumentSnapshot): Song | null => {
  const result = songSchema.safeParse(doc.data())
  if (!result.success) {
    console.error(`Unexpected song ${doc.id}: ${result.error.message}`)
    return null
  }
  const song = result.data
  return {
    id: doc.id,
    name: song.name,
    createdAt: song.createdAt.toDate().toISOString(),
    updatedAt: song.updatedAt.toDate().toISOString(),
    publishedAt: song.publishedAt?.toDate().toISOString() ?? null,
    isPublic: song.isPublic === true,
    playCount: song.playCount ?? 0,
    author: { id: song.userId, name: song.user?.name ?? null },
  }
}

// The Admin SDK is not limited by firestore.rules, so everything that is not
// public has to go through this
const canRead = (
  { isPublic, userId }: { isPublic?: boolean | null; userId: string },
  viewerId: string | null,
) => isPublic === true || userId === viewerId

export const listPublicSongs = async (
  db: Firestore,
  { limit, cursor }: { limit: number; cursor: Cursor | null },
) => {
  let query = db
    .collection("songs")
    .where("isPublic", "==", true)
    .orderBy("publishedAt", "desc")
    .orderBy(FieldPath.documentId(), "desc")
  if (cursor !== null) {
    query = query.startAfter(cursor.publishedAt, cursor.id)
  }
  // One more than asked for, to know whether there is a next page
  const { docs } = await query.limit(limit + 1).get()
  const page = docs.slice(0, limit)
  const last = page.at(-1)

  return {
    songs: page.map(toSong).filter((song) => song !== null),
    nextCursor:
      docs.length > limit && last !== undefined
        ? encodeCursor({ publishedAt: last.get("publishedAt"), id: last.id })
        : null,
  }
}

export const getSong = async (
  db: Firestore,
  id: string,
  viewerId: string | null,
): Promise<Song | null> => {
  const doc = await db.collection("songs").doc(id).get()
  if (!doc.exists) {
    return null
  }
  const song = toSong(doc)
  if (
    song === null ||
    !canRead({ isPublic: song.isPublic, userId: song.author.id }, viewerId)
  ) {
    return null
  }
  return song
}

export const getSongMidi = async (
  db: Firestore,
  id: string,
  viewerId: string | null,
): Promise<Uint8Array | null> => {
  const doc = await db.collection("songs").doc(id).get()
  const song = songSchema.safeParse(doc.data())
  if (!song.success || !canRead(song.data, viewerId)) {
    return null
  }

  // People write dataRef themselves, so it can point to any document. It must
  // be song data that the viewer may read on its own.
  const dataRef = doc.get("dataRef")
  if (
    !(dataRef instanceof DocumentReference) ||
    dataRef.parent.path !== "songData"
  ) {
    return null
  }
  const data = songDataSchema.safeParse((await dataRef.get()).data())
  if (!data.success || !canRead(data.data, viewerId)) {
    return null
  }
  return data.data.data
}
