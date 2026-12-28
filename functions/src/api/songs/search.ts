import { gunzipSync, gzipSync } from "node:zlib"
import {
  type DocumentSnapshot,
  type Firestore,
  type Query,
  Timestamp,
} from "firebase-admin/firestore"
import { z } from "zod"
import { encodeCursor } from "./cursor.js"
import {
  getSongs,
  type Page,
  publicSongs,
  publishedSongs,
  songsPublishedAfter,
} from "./songs.js"

// Firestore can not search in text. The names and tags of all public songs are
// kept in one document instead, so that a search does not read every song. It
// only tells which songs may match: what people get is read from the songs
// themselves, which also leaves out those that are no longer public.

/** Milliseconds of publishedAt, ID, and the text to search in */
const entrySchema = z.tuple([z.number(), z.string(), z.string()])
type Entry = z.output<typeof entrySchema>

/** Until then, a search does not know about new names and tags */
const MAX_AGE_MS = 24 * 60 * 60 * 1000
/** Keeps the document below the 1 MiB that Firestore allows */
const MAX_ENTRIES = 15_000
const MAX_TEXT_LENGTH = 200
/** The clocks of Firestore and of this server can differ */
const CLOCK_TOLERANCE_MS = 60 * 1000

/** Full-width letters and capitals match the usual ones */
const normalize = (text: string) => text.normalize("NFKC").toLowerCase()

const toEntry = (doc: DocumentSnapshot): Entry[] => {
  const publishedAt = doc.get("publishedAt")
  const texts = [
    doc.get("name"),
    doc.get("user.name"),
    ...(doc.get("tags") ?? []),
  ]
  return publishedAt instanceof Timestamp
    ? [
        [
          publishedAt.toMillis(),
          doc.id,
          texts
            .filter((text) => typeof text === "string")
            .map((text) => normalize(text).slice(0, MAX_TEXT_LENGTH))
            .join("\n"),
        ],
      ]
    : []
}

const loadEntries = async (songs: Query): Promise<Entry[]> => {
  const { docs } = await songs
    .orderBy("publishedAt", "desc")
    .limit(MAX_ENTRIES)
    .select("name", "user.name", "tags", "publishedAt")
    .get()
  return docs.flatMap(toEntry)
}

const loadIndex = async (db: Firestore): Promise<Entry[]> => {
  const ref = db.collection("searchIndex").doc("songs")
  const now = Date.now()
  const stored = await ref.get()
  const createdAt = stored.get("createdAt")
  if (
    createdAt instanceof Timestamp &&
    now - createdAt.toMillis() < MAX_AGE_MS
  ) {
    const entries = entrySchema
      .array()
      .parse(JSON.parse(gunzipSync(stored.get("data")).toString()))
    const newer = await loadEntries(
      songsPublishedAfter(
        publicSongs(db),
        Timestamp.fromMillis(createdAt.toMillis() - CLOCK_TOLERANCE_MS),
      ),
    )
    const newerIds = new Set(newer.map(([, id]) => id))
    return [...newer, ...entries.filter(([, id]) => !newerIds.has(id))]
  }

  const entries = await loadEntries(publishedSongs(publicSongs(db)))
  await ref.set({
    data: gzipSync(JSON.stringify(entries)),
    createdAt: Timestamp.fromMillis(now),
    // Firestore deletes it then, so that the names of deleted songs do not stay
    // when nobody searches
    expiresAt: Timestamp.fromMillis(now + MAX_AGE_MS),
  })
  return entries
}

/** Newest first, like the other lists */
const compare = (
  [dateA, idA]: readonly [number, string, ...unknown[]],
  [dateB, idB]: readonly [number, string, ...unknown[]],
) => dateB - dateA || (idA < idB ? 1 : idA > idB ? -1 : 0)

/**
 * Songs with all words of the text in their name, their tags or the name of
 * their author, newest first. A page can have fewer songs than asked for.
 */
export const searchPublicSongs = async (
  db: Firestore,
  text: string,
  { limit, cursor }: Page,
) => {
  const words = normalize(text).split(/\s+/).filter(Boolean)
  const start =
    cursor === null
      ? null
      : ([
          typeof cursor.value === "number"
            ? cursor.value
            : cursor.value.toMillis(),
          cursor.id,
        ] as const)
  const matches = (await loadIndex(db))
    .filter(
      (entry) =>
        (start === null || compare(start, entry) < 0) &&
        words.every((word) => entry[2].includes(word)),
    )
    .sort(compare)
  const page = matches.slice(0, limit)
  const last = page.at(-1)
  const songs = await getSongs(
    db,
    page.map(([, id]) => id),
  )
  return {
    songs: songs.filter((song) => song.isPublic),
    nextCursor:
      matches.length > limit && last !== undefined
        ? encodeCursor({ value: last[0], id: last[1] })
        : null,
  }
}
