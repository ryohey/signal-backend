import { type Firestore, Timestamp } from "firebase-admin/firestore"
import { type Song, songSchema } from "./song.js"

const DAY = 24 * 60 * 60 * 1000
export const KEEP_DAYS = 30
// Firestore documents hold 1 MiB, with some room for the other fields
const MAX_BYTES = 1024 * 1024 - 4096

/**
 * Drafts are songs that an AI made for somebody. They need no account: who
 * knows the ID can read them. A draft never changes. Every edit makes a new
 * one, so that the players and the links in a conversation keep showing what
 * they showed, and the AI can go back to any version. Firestore deletes them
 * after a while, by the TTL policy in firestore.indexes.json.
 *
 * Returns null when the song is too large.
 */
export const saveDraft = async (
  db: Firestore,
  song: Song,
): Promise<string | null> => {
  const json = JSON.stringify(song)
  if (Buffer.byteLength(json) > MAX_BYTES) {
    return null
  }
  const now = Date.now()
  const { id } = await db.collection("drafts").add({
    song: json,
    createdAt: Timestamp.fromMillis(now),
    expiresAt: Timestamp.fromMillis(now + KEEP_DAYS * DAY),
  })
  return id
}

export const getDraft = async (
  db: Firestore,
  id: string,
): Promise<Song | null> => {
  // Anything else is no ID that Firestore made, and could be a path
  if (!/^[A-Za-z0-9]{20}$/.test(id)) {
    return null
  }
  const doc = await db.collection("drafts").doc(id).get()
  const json = doc.get("song")
  return typeof json === "string" ? songSchema.parse(JSON.parse(json)) : null
}
