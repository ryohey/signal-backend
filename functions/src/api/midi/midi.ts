import axios from "axios"
import {
  type DocumentSnapshot,
  FieldValue,
  type Firestore,
  Timestamp,
} from "firebase-admin/firestore"
import { read } from "midifile-ts"
import { createRestrictedAgents, isPublicAddress } from "./publicAgents.js"

// Firestore documents hold 1 MiB, with some room for the other fields
export const MAX_MIDI_BYTES = 1024 * 1024 - 4096

const DAY = 24 * 60 * 60 * 1000
const KEEP_DAYS = 30

// Firestore deletes files some time after this, by the TTL policy in
// firestore.indexes.json
const createExpiresAt = () => Timestamp.fromMillis(Date.now() + KEEP_DAYS * DAY)

// Written at most once a day for each file
const needsExtension = (file: DocumentSnapshot) => {
  const expiresAt: Timestamp | undefined = file.get("expiresAt")
  return (
    expiresAt === undefined ||
    expiresAt.toMillis() < Date.now() + (KEEP_DAYS - 1) * DAY
  )
}

// Anyone can pass a URL here, so it must not reach the network of the function.
// The emulator may also load files of this computer.
const agents = createRestrictedAgents(
  (address) =>
    isPublicAddress(address) ||
    (process.env.FUNCTIONS_EMULATOR === "true" && address === "127.0.0.1"),
)

/**
 * Loads a MIDI file of another site, which a browser may not do itself. Every
 * file is downloaded once and kept until nobody has used it for a while. Throws
 * when it is not a MIDI file.
 */
export const loadMidiFile = async (
  db: Firestore,
  url: string,
): Promise<DocumentSnapshot> => {
  if (!["http:", "https:"].includes(new URL(url).protocol)) {
    throw new Error("Only web addresses can be loaded")
  }

  const midis = db.collection("midis")
  const stored = (await midis.where("url", "==", url).limit(1).get()).docs[0]
  if (stored !== undefined) {
    if (needsExtension(stored)) {
      await stored.ref.update({ expiresAt: createExpiresAt() })
    }
    return stored
  }

  const { data } = await axios.get(url, {
    ...agents,
    // A proxy would connect in place of the agents
    proxy: false,
    responseType: "arraybuffer",
    maxContentLength: MAX_MIDI_BYTES,
    timeout: 30_000,
  })
  // Throws when it can not be read. The editor reads it with the same library.
  // Others match the notes too, which takes minutes for some files.
  read(data)

  const ref = await midis.add({
    url,
    data,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    expiresAt: createExpiresAt(),
  })
  return ref.get()
}
