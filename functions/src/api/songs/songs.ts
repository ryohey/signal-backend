import {
  DocumentReference,
  type DocumentSnapshot,
  FieldPath,
  FieldValue,
  type Firestore,
  type Query,
  Timestamp,
  type Transaction,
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

interface Page {
  limit: number
  cursor: Cursor | null
}

const listSongs = async (
  songs: Query,
  dateField: "publishedAt" | "updatedAt",
  { limit, cursor }: Page,
) => {
  let query = songs
    .orderBy(dateField, "desc")
    .orderBy(FieldPath.documentId(), "desc")
  if (cursor !== null) {
    query = query.startAfter(cursor.date, cursor.id)
  }
  // One more than asked for, to know whether there is a next page
  const { docs } = await query.limit(limit + 1).get()
  const page = docs.slice(0, limit)
  const last = page.at(-1)

  return {
    songs: page.map(toSong).filter((song) => song !== null),
    nextCursor:
      docs.length > limit && last !== undefined
        ? encodeCursor({ date: last.get(dateField), id: last.id })
        : null,
  }
}

const publicSongs = (db: Firestore) =>
  db.collection("songs").where("isPublic", "==", true)

export const listPublicSongs = (db: Firestore, page: Page) =>
  listSongs(publicSongs(db), "publishedAt", page)

/** Includes private songs when people look at their own */
export const listSongsOfUser = (
  db: Firestore,
  userId: string,
  viewerId: string | null,
  page: Page,
) =>
  userId === viewerId
    ? listSongs(
        db.collection("songs").where("userId", "==", userId),
        "updatedAt",
        page,
      )
    : listSongs(
        publicSongs(db).where("userId", "==", userId),
        "publishedAt",
        page,
      )

/** Returns false when there is no such published song */
export const countPlay = async (db: Firestore, id: string) => {
  const ref = db.collection("songs").doc(id)
  return db.runTransaction(async (transaction) => {
    if ((await transaction.get(ref)).get("isPublic") !== true) {
      return false
    }
    transaction.update(ref, { playCount: FieldValue.increment(1) })
    return true
  })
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

// Editors that use Firestore directly write dataRef themselves, so it can point
// to any document. Who may use the data has to be checked as well.
const getDataRef = (song: DocumentSnapshot): DocumentReference | null => {
  const dataRef = song.get("dataRef")
  return dataRef instanceof DocumentReference &&
    dataRef.parent.path === "songData"
    ? dataRef
    : null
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

  // It must be song data that the viewer may read on its own
  const dataRef = getDataRef(doc)
  if (dataRef === null) {
    return null
  }
  const data = songDataSchema.safeParse((await dataRef.get()).data())
  if (!data.success || !canRead(data.data, viewerId)) {
    return null
  }
  return data.data.data
}

export interface SongContent {
  name: string
  midi: Uint8Array
}

export const createSong = async (
  db: Firestore,
  userId: string,
  { name, midi }: SongContent,
): Promise<string> => {
  const now = Timestamp.now()
  const common = { userId, createdAt: now, updatedAt: now }
  const ref = db.collection("songs").doc()
  const dataRef = db.collection("songData").doc()
  await db
    .batch()
    .create(dataRef, { ...common, data: midi })
    .create(ref, { ...common, name, dataRef })
    .commit()
  return ref.id
}

interface OwnSong {
  ref: DocumentReference
  /** null when the data is gone, or belongs to somebody else */
  dataRef: DocumentReference | null
}

/** Returns null when there is no such song, or it belongs to somebody else */
const getOwnSong = async (
  db: Firestore,
  transaction: Transaction,
  id: string,
  userId: string,
): Promise<OwnSong | null> => {
  const ref = db.collection("songs").doc(id)
  const song = await transaction.get(ref)
  if (song.get("userId") !== userId) {
    return null
  }
  const dataRef = getDataRef(song)
  if (
    dataRef === null ||
    (await transaction.get(dataRef)).get("userId") !== userId
  ) {
    return { ref, dataRef: null }
  }
  return { ref, dataRef }
}

// The functions below return false when the song can not be changed, because
// there is none or it belongs to somebody else

export const updateSong = (
  db: Firestore,
  id: string,
  userId: string,
  { name, midi }: SongContent,
): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    if (song === null || song.dataRef === null) {
      return false
    }
    const updatedAt = Timestamp.now()
    transaction.update(song.ref, { name, updatedAt })
    transaction.update(song.dataRef, { data: midi, updatedAt })
    return true
  })

export const publishSong = (
  db: Firestore,
  id: string,
  author: { id: string; name: string },
): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, author.id)
    if (song === null || song.dataRef === null) {
      return false
    }
    const now = Timestamp.now()
    const userRef = db.collection("users").doc(author.id)
    let user = (await transaction.get(userRef)).data()
    if (user === undefined) {
      // From now on others can open the page of the author
      user = { name: author.name, bio: "", createdAt: now, updatedAt: now }
      transaction.create(userRef, user)
    }
    transaction.update(song.ref, { isPublic: true, publishedAt: now, user })
    transaction.update(song.dataRef, { isPublic: true })
    return true
  })

export const unpublishSong = (
  db: Firestore,
  id: string,
  userId: string,
): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    if (song === null) {
      return false
    }
    transaction.update(song.ref, { isPublic: false, publishedAt: null })
    if (song.dataRef !== null) {
      transaction.update(song.dataRef, { isPublic: false })
    }
    return true
  })

export const deleteSong = (
  db: Firestore,
  id: string,
  userId: string,
): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    if (song === null) {
      return false
    }
    transaction.delete(song.ref)
    if (song.dataRef !== null) {
      transaction.delete(song.dataRef)
    }
    return true
  })
