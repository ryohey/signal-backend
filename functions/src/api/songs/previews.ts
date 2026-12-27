import {
  DocumentReference,
  type Firestore,
  Timestamp,
} from "firebase-admin/firestore"
import type { ConnectedApp } from "../connections/connections.js"
import { getVersionRef, historyRef } from "./versions.js"

const DAY_MS = 24 * 60 * 60 * 1000
const KEEP_DAYS = 30

// The player in a conversation has no account, so it can not load a private
// song. It gets an address that is valid for a while, and that nobody can
// guess. It leads to one version of the song, and ends with the connection of the
// app.

export const createPreview = async (
  db: Firestore,
  { userId, clientId }: ConnectedApp,
  { id: songId, version }: { id: string; version: string },
): Promise<string> => {
  const { id } = await db.collection("previews").add({
    userId,
    clientId,
    dataRef: getVersionRef(historyRef(db, userId, songId), version),
    expiresAt: Timestamp.fromMillis(Date.now() + KEEP_DAYS * DAY_MS),
  })
  return id
}

export const getPreview = async (
  db: Firestore,
  id: string,
): Promise<Uint8Array | null> => {
  const preview = await db.collection("previews").doc(id).get()
  const dataRef = preview.get("dataRef")
  if (
    !(dataRef instanceof DocumentReference) ||
    preview.get("expiresAt").toMillis() < Date.now()
  ) {
    return null
  }
  // The file is gone with the song, or when the history has too many versions
  const data = (await dataRef.get()).get("data")
  return data instanceof Uint8Array ? data : null
}
