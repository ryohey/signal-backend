import { FieldValue, type Firestore, Timestamp } from "firebase-admin/firestore"
import {
  getOwnSong,
  type OwnSong,
  type SavedSong,
  type SongContent,
} from "./songs.js"

// An AI changes the songs of a person in place. The person did not see what it
// does before it was saved, so the version before stays for a while. It is the
// old document in songData, and the song points to a new one.

/** Firestore deletes old versions then, see firestore.indexes.json */
export const KEEP_VERSIONS_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

/** Fields that only an old version has. The song has no use for them. */
const createVersionFields = (id: string, { name }: OwnSong) => ({
  versionOf: id,
  name,
  expiresAt: Timestamp.fromMillis(Date.now() + KEEP_VERSIONS_DAYS * DAY_MS),
  // Only the person can still read it
  isPublic: false,
})

const NO_VERSION_FIELDS = {
  versionOf: FieldValue.delete(),
  name: FieldValue.delete(),
  // Or Firestore would delete the song of the person
  expiresAt: FieldValue.delete(),
}

export interface ReplacedSong extends SavedSong {
  /** The version from before */
  previousVersion: string
}

/**
 * Saves a song over the version from ifUpdatedAt, and keeps that one. Returns
 * false when there is no such song, or it belongs to somebody else.
 */
export const replaceSong = (
  db: Firestore,
  id: string,
  userId: string,
  { name, midi }: SongContent,
  ifUpdatedAt: string,
): Promise<ReplacedSong | false | "changed"> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    if (song === null || song.dataRef === null) {
      return false
    }
    if (song.updatedAt !== ifUpdatedAt) {
      return "changed"
    }
    const now = Timestamp.now()
    const dataRef = db.collection("songData").doc()
    transaction.create(dataRef, {
      userId,
      isPublic: song.isPublic,
      createdAt: now,
      updatedAt: now,
      data: midi,
    })
    transaction.update(song.dataRef, createVersionFields(id, song))
    transaction.update(song.ref, { name, dataRef, updatedAt: now })
    return {
      id,
      updatedAt: now.toDate().toISOString(),
      previousVersion: song.dataRef.id,
    }
  })

/**
 * Goes back to an old version. The one from now stays as an old version, so
 * this can be undone too. Returns false when there is no such song or version.
 */
export const restoreVersion = (
  db: Firestore,
  id: string,
  userId: string,
  version: string,
): Promise<ReplacedSong | false> =>
  db.runTransaction(async (transaction) => {
    const song = await getOwnSong(db, transaction, id, userId)
    const dataRef = db.collection("songData").doc(version)
    const data = await transaction.get(dataRef)
    if (
      song === null ||
      song.dataRef === null ||
      data.get("userId") !== userId ||
      data.get("versionOf") !== id
    ) {
      return false
    }
    const now = Timestamp.now()
    transaction.update(dataRef, {
      ...NO_VERSION_FIELDS,
      isPublic: song.isPublic,
      updatedAt: now,
    })
    transaction.update(song.dataRef, createVersionFields(id, song))
    transaction.update(song.ref, {
      name: data.get("name"),
      dataRef,
      updatedAt: now,
    })
    return {
      id,
      updatedAt: now.toDate().toISOString(),
      previousVersion: song.dataRef.id,
    }
  })
