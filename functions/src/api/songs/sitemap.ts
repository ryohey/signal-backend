import { type Firestore, Timestamp } from "firebase-admin/firestore"
import { Hono } from "hono"
import { publicSongs, publishedSongs } from "./songs.js"

/** With as many authors at most, this is what one sitemap can hold */
const MAX_SONGS = 25_000
/** Every load reads all public songs, and anyone can ask for it */
const MAX_AGE_MS = 10 * 60 * 1000

export interface SitemapEntry {
  id: string
  updatedAt: string
}

export interface Sitemap {
  songs: SitemapEntry[]
  /** Everyone with a public song. The date is the one of their newest song. */
  users: SitemapEntry[]
}

const loadSitemap = async (db: Firestore): Promise<Sitemap> => {
  const { docs } = await publishedSongs(publicSongs(db))
    .orderBy("publishedAt", "desc")
    .limit(MAX_SONGS)
    .select("userId", "updatedAt", "publishedAt")
    .get()

  const songs: SitemapEntry[] = []
  const users = new Map<string, string>()
  for (const doc of docs) {
    const publishedAt = doc.get("publishedAt")
    const updatedAt = doc.get("updatedAt")
    const userId = doc.get("userId")
    if (
      !(publishedAt instanceof Timestamp) ||
      !(updatedAt instanceof Timestamp) ||
      typeof userId !== "string"
    ) {
      // getSong does not show it either
      continue
    }
    // The page changed when the song was published, too
    const changedAt = Math.max(publishedAt.toMillis(), updatedAt.toMillis())
    songs.push({ id: doc.id, updatedAt: new Date(changedAt).toISOString() })
    if (!users.has(userId)) {
      users.set(userId, publishedAt.toDate().toISOString())
    }
  }
  return {
    songs,
    users: Array.from(users, ([id, updatedAt]) => ({ id, updatedAt })),
  }
}

/** Keeps the list for a while, so that nobody can make it expensive */
export const createSitemapLoader = (db: Firestore, now = Date.now) => {
  let cache: { sitemap: Promise<Sitemap>; expiresAt: number } | null = null
  return () => {
    if (cache === null || cache.expiresAt <= now()) {
      const sitemap = loadSitemap(db)
      cache = { sitemap, expiresAt: now() + MAX_AGE_MS }
      sitemap.catch(() => {
        // Try again with the next request
        cache = null
      })
    }
    return cache.sitemap
  }
}

export const createSitemapRoute = (db: Firestore) => {
  const getSitemap = createSitemapLoader(db)
  return new Hono().get("/", async (c) => c.json(await getSitemap(), 200))
}
