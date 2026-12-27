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
import { isAdmin } from "../admin/admins.js"
import { type Cursor, encodeCursor } from "./cursor.js"
import { NO_OWNER, songDataSchema, songSchema } from "./schema.js"

export interface Song {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  publishedAt: string | null
  isPublic: boolean
  /** An administrator took it down, so it is not public either */
  isHidden: boolean
  playCount: number
  description: string
  tags: string[]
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
    isHidden: song.hiddenAt != null,
    playCount: song.playCount ?? 0,
    description: song.description ?? "",
    tags: song.tags ?? [],
    author: { id: song.userId, name: song.user?.name ?? null },
  }
}

// The Admin SDK is not limited by firestore.rules, so everything that is not
// public has to go through this
const canRead = (
  { isPublic, userId }: { isPublic?: boolean | null; userId: string },
  viewerId: string | null,
) => isPublic === true || userId === viewerId || userId === NO_OWNER

export interface Page {
  limit: number
  cursor: Cursor | null
}

const listSongs = async (
  songs: Query,
  orderedBy: "publishedAt" | "updatedAt" | "playCount",
  { limit, cursor }: Page,
) => {
  let query = songs
    .orderBy(orderedBy, "desc")
    .orderBy(FieldPath.documentId(), "desc")
  if (cursor !== null) {
    query = query.startAfter(cursor.value, cursor.id)
  }
  // One more than asked for, to know whether there is a next page
  const { docs } = await query.limit(limit + 1).get()
  const page = docs.slice(0, limit)
  const last = page.at(-1)

  return {
    songs: page.map(toSong).filter((song) => song !== null),
    nextCursor:
      docs.length > limit && last !== undefined
        ? encodeCursor({ value: last.get(orderedBy), id: last.id })
        : null,
  }
}

export const publicSongs = (db: Firestore) =>
  db.collection("songs").where("isPublic", "==", true)

export const listPublicSongs = (db: Firestore, page: Page) =>
  listSongs(publicSongs(db), "publishedAt", page)

export const listSongsWithTag = (db: Firestore, tag: string, page: Page) =>
  listSongs(
    publicSongs(db).where("tags", "array-contains", tag),
    "publishedAt",
    page,
  )

/** Leaves out songs that nobody has played, because they have no play count */
export const listPopularSongs = (db: Firestore, page: Page) =>
  listSongs(publicSongs(db), "playCount", page)

const DAY_MS = 24 * 60 * 60 * 1000
const MONTH_MS = 30 * DAY_MS

const inDays = (days: number) =>
  Timestamp.fromMillis(Date.now() + days * DAY_MS)

/** Far more than people publish in a month. Limits what a request costs. */
const MAX_SONGS_OF_MONTH = 500

/** The most played songs of those published in the last 30 days, on one page */
export const listPopularSongsOfMonth = async (
  db: Firestore,
  { limit }: Pick<Page, "limit">,
) => {
  const { docs } = await publicSongs(db)
    .where("publishedAt", ">", Timestamp.fromMillis(Date.now() - MONTH_MS))
    .orderBy("publishedAt", "desc")
    .limit(MAX_SONGS_OF_MONTH)
    .get()
  return {
    songs: docs
      .map(toSong)
      .filter((song) => song !== null)
      // Newer songs stay first among those with the same count
      .sort((a, b) => b.playCount - a.playCount)
      .slice(0, limit),
    nextCursor: null,
  }
}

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
  if (song === null) {
    return null
  }
  const { isPublic, isHidden, author } = song
  return canRead({ isPublic, userId: author.id }, viewerId) ||
    (isHidden && (await isAdmin(db, viewerId)))
    ? song
    : null
}

/** Leaves out songs that do not exist. Only for those who may see all of them. */
export const getSongs = async (
  db: Firestore,
  ids: string[],
): Promise<Song[]> => {
  if (ids.length === 0) {
    return []
  }
  const docs = await db.getAll(
    ...ids.map((id) => db.collection("songs").doc(id)),
  )
  return docs
    .filter((doc) => doc.exists)
    .map(toSong)
    .filter((song) => song !== null)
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

export interface SongContent {
  name: string
  midi: Uint8Array
}

export interface StoredSong extends SongContent {
  userId: string
  updatedAt: string
  /** Where the MIDI file is, for createPreview */
  dataRef: DocumentReference
}

export const getSongContent = async (
  db: Firestore,
  id: string,
  viewerId: string | null,
): Promise<StoredSong | null> => {
  const doc = await db.collection("songs").doc(id).get()
  const song = songSchema.safeParse(doc.data())
  if (!song.success) {
    return null
  }
  const { userId, hiddenAt } = song.data
  // Administrators see what the owner sees of a song they hid
  const readerId =
    hiddenAt != null && (await isAdmin(db, viewerId)) ? userId : viewerId
  if (!canRead(song.data, readerId)) {
    return null
  }

  // It must be song data that the viewer may read on its own
  const dataRef = getDataRef(doc)
  if (dataRef === null) {
    return null
  }
  const data = songDataSchema.safeParse((await dataRef.get()).data())
  if (!data.success || !canRead(data.data, readerId)) {
    return null
  }
  return {
    name: song.data.name,
    midi: data.data.data,
    userId,
    updatedAt: song.data.updatedAt.toDate().toISOString(),
    dataRef,
  }
}

/** What is known about a song after it was saved */
export interface SavedSong {
  id: string
  /** Changes with every save. See updateSong. */
  updatedAt: string
}

const addSong = async (
  db: Firestore,
  owner: { userId: string; expiresAt?: Timestamp },
  { name, midi }: SongContent,
): Promise<SavedSong> => {
  const now = Timestamp.now()
  const common = { ...owner, createdAt: now, updatedAt: now }
  const ref = db.collection("songs").doc()
  const dataRef = db.collection("songData").doc()
  await db
    .batch()
    .create(dataRef, { ...common, data: midi })
    .create(ref, { ...common, name, dataRef })
    .commit()
  return { id: ref.id, updatedAt: now.toDate().toISOString() }
}

export const createSong = (
  db: Firestore,
  userId: string,
  content: SongContent,
) => addSong(db, { userId }, content)

/** Firestore deletes shared songs then, see firestore.indexes.json */
export const KEEP_SHARED_SONGS_DAYS = 30

/**
 * Saves a song for somebody who has no account, or is not signed in. Everyone
 * who knows its ID can read it, but it is in no list. It never changes, because
 * only an owner can change a song. The editor opens it as a new song, like the
 * public songs of others, and saving it there makes a copy that stays.
 */
export const createSharedSong = (db: Firestore, content: SongContent) =>
  addSong(
    db,
    {
      userId: NO_OWNER,
      expiresAt: inDays(KEEP_SHARED_SONGS_DAYS),
    },
    content,
  )

export interface OwnSong {
  ref: DocumentReference
  name: string
  isPublic: boolean
  updatedAt: string | null
  /** null when the data is gone, or belongs to somebody else */
  dataRef: DocumentReference | null
  isHidden: boolean
}

/** Returns null when there is no such song, or it belongs to somebody else */
export const getOwnSong = async (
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
  const updatedAt = song.get("updatedAt")
  const common = {
    ref,
    name: String(song.get("name") ?? ""),
    isPublic: song.get("isPublic") === true,
    updatedAt:
      updatedAt instanceof Timestamp ? updatedAt.toDate().toISOString() : null,
    isHidden: song.get("hiddenAt") != null,
  }
  const dataRef = getDataRef(song)
  if (
    dataRef === null ||
    (await transaction.get(dataRef)).get("userId") !== userId
  ) {
    return { ...common, dataRef: null }
  }
  return { ...common, dataRef }
}

// The functions below return false when the song can not be changed, because
// there is none or it belongs to somebody else

/**
 * Somebody who knows only an older version would undo what was saved in the
 * meantime. With ifUpdatedAt, the song is only saved over that version.
 * Editors from before it was there leave it out.
 */
export const updateSong = (
  db: Firestore,
  id: string,
  userId: string,
  { name, midi }: SongContent,
  ifUpdatedAt?: string,
): Promise<SavedSong | false | "changed"> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    if (song === null || song.dataRef === null) {
      return false
    }
    if (ifUpdatedAt !== undefined && song.updatedAt !== ifUpdatedAt) {
      return "changed"
    }
    const updatedAt = Timestamp.now()
    transaction.update(song.ref, { name, updatedAt })
    transaction.update(song.dataRef, { data: midi, updatedAt })
    return { id, updatedAt: updatedAt.toDate().toISOString() }
  })

export const publishSong = (
  db: Firestore,
  id: string,
  author: { id: string; name: string },
): Promise<boolean | "hidden"> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, author.id)
    if (song === null || song.dataRef === null) {
      return false
    }
    if (song.isHidden) {
      return "hidden"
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
    const versions = await transaction.get(
      db
        .collection("songData")
        .where("userId", "==", userId)
        .where("versionOf", "==", id)
        .select(),
    )
    for (const version of versions.docs) {
      transaction.delete(version.ref)
    }
    transaction.delete(song.ref)
    if (song.dataRef !== null) {
      transaction.delete(song.dataRef)
    }
    return true
  })

// The two functions below are for administrators

/** Returns false when there is no such published song */
export const hideSong = (db: Firestore, id: string): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const doc = await transaction.get(db.collection("songs").doc(id))
    if (doc.get("hiddenAt") != null) {
      return true
    }
    if (doc.get("isPublic") !== true) {
      return false
    }
    const song = await getOwnSong(db, transaction, id, doc.get("userId"))
    if (song === null) {
      return false
    }
    // publishedAt stays, so that unhideSong knows that it was published
    transaction.update(song.ref, {
      isPublic: false,
      hiddenAt: Timestamp.now(),
    })
    if (song.dataRef !== null) {
      transaction.update(song.dataRef, { isPublic: false })
    }
    return true
  })

/**
 * Makes the song public again, unless its owner took it back in the meantime.
 * Returns false when there is no such hidden song.
 */
export const unhideSong = (db: Firestore, id: string): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const doc = await transaction.get(db.collection("songs").doc(id))
    if (doc.get("hiddenAt") == null) {
      return false
    }
    const song = await getOwnSong(db, transaction, id, doc.get("userId"))
    if (song === null) {
      return false
    }
    const isPublic = doc.get("publishedAt") != null && song.dataRef !== null
    transaction.update(song.ref, { isPublic, hiddenAt: FieldValue.delete() })
    if (song.dataRef !== null) {
      transaction.update(song.dataRef, { isPublic })
    }
    return true
  })
