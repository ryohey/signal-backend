import {
  type Firestore,
  Timestamp,
  type Transaction,
  type WriteBatch,
} from "firebase-admin/firestore"
import { HTTPException } from "hono/http-exception"
import type { SongContent } from "./songs.js"

interface Revision {
  id: string
  name: string
  label: string | null
  kind: "manual" | "auto" | "named"
  createdAt: string
}

// Keep a bounded, private directory so listing versions never reads MIDI bytes.
export const historyRef = (db: Firestore, userId: string, id: string) =>
  db.collection("users").doc(userId).collection("songHistories").doc(id)

/** Older ones are deleted, unless the person gave them a name */
export const KEPT_SAVES = 50

type History = ReturnType<typeof historyRef>

/** The MIDI file of a version */
export const getVersionRef = (ref: History, version: string) =>
  ref.collection("versions").doc(version)

/** Returns the ID of the new version */
export function appendRevision(
  writer: Transaction | WriteBatch,
  ref: History,
  entries: Revision[],
  content: SongContent,
  kind: Revision["kind"],
  label: string | null,
  date: Timestamp,
) {
  const file = ref.collection("versions").doc()
  entries.unshift({
    id: file.id,
    name: content.name,
    label,
    kind,
    createdAt: date.toDate().toISOString(),
  })
  checkNames(entries)
  const unnamed = entries.filter(
    (entry) => entry.kind === kind && entry.label === null,
  )
  const expired =
    kind === "auto" ? compactAutosaves(unnamed) : unnamed.slice(KEPT_SAVES)
  for (const entry of expired) {
    entries.splice(entries.indexOf(entry), 1)
    writer.delete(ref.collection("versions").doc(entry.id))
  }
  writer.create(file, { data: content.midi })
  return file.id
}

export async function readHistory(tx: Transaction, ref: History) {
  return ((await tx.get(ref)).get("entries") ?? []) as Revision[]
}

export async function saveVersion(
  db: Firestore,
  id: string,
  userId: string,
  content: SongContent,
  label: string | null,
) {
  return db.runTransaction(async (tx) => {
    const song = await tx.get(db.collection("songs").doc(id))
    if (song.get("userId") !== userId) return false
    const ref = historyRef(db, userId, id)
    const entries = await readHistory(tx, ref)
    appendRevision(
      tx,
      ref,
      entries,
      content,
      label === null ? "auto" : "named",
      label,
      Timestamp.now(),
    )
    tx.set(ref, { entries })
    return true
  })
}

export async function listVersions(db: Firestore, id: string, userId: string) {
  return db.runTransaction(async (tx) => {
    const ref = historyRef(db, userId, id)
    const song = await tx.get(db.collection("songs").doc(id))
    if (song.get("userId") !== userId) return null
    return readHistory(tx, ref)
  })
}

export async function renameVersion(
  db: Firestore,
  id: string,
  userId: string,
  version: string,
  label: string,
) {
  return db.runTransaction(async (tx) => {
    const ref = historyRef(db, userId, id)
    const song = await tx.get(db.collection("songs").doc(id))
    if (song.get("userId") !== userId) return false
    const entries = await readHistory(tx, ref)
    const entry = entries.find((entry) => entry.id === version)
    if (!entry) return false
    entry.label = label
    checkNames(entries)
    tx.set(ref, { entries })
    return true
  })
}

export async function versionMidi(
  db: Firestore,
  id: string,
  userId: string,
  version: string,
) {
  const song = await db.collection("songs").doc(id).get()
  if (song.get("userId") !== userId) return null
  const file = await historyRef(db, userId, id)
    .collection("versions")
    .doc(version)
    .get()
  return file.get("data") as Uint8Array | undefined
}
function checkNames(entries: Revision[]) {
  if (entries.filter((entry) => entry.label !== null).length > 50)
    throw new HTTPException(409, {
      message: "Limit of 50 named versions reached",
    })
}

// Newest first. Compact only under pressure. Reserve half the slots for recent
// edits, then retain the last save in each UTC hour and later each UTC day.
export function compactAutosaves<T extends { createdAt: string }>(
  autosaves: T[],
) {
  const latest = autosaves[0]
  if (!latest || autosaves.length < 30) return []
  const hour = 3600000
  const day = 24 * hour
  const now = Date.parse(latest.createdAt)
  const buckets = new Set<string>()
  const expired: T[] = []
  const hourly: T[] = []
  const daily: T[] = []
  for (const save of autosaves.slice(15)) {
    const time = Date.parse(save.createdAt)
    const age = now - time
    const interval = age < day ? hour : day
    const key = `${interval}-${Math.floor(time / interval)}`
    if (age >= 7 * day || buckets.has(key)) {
      expired.push(save)
    } else {
      buckets.add(key)
      if (interval === hour) hourly.push(save)
      else daily.push(save)
    }
  }
  // Keep daily checkpoints when many hours in a single day are represented.
  expired.push(...hourly.slice(15 - daily.length))
  // A deleted MIDI document may be nearly 1 MiB. Bound transaction size,
  // continuing compaction the next time the directory fills up.
  return expired.reverse().slice(0, 6)
}
