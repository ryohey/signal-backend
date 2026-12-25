import tonejsMidi from "@tonejs/midi"
import axios from "axios"
import {
  type DocumentSnapshot,
  FieldValue,
  type Firestore,
} from "firebase-admin/firestore"
import { createRestrictedAgents, isPublicAddress } from "./publicAgents.js"

// A CommonJS module, whose names can not be imported
const { Midi } = tonejsMidi

// Firestore documents hold 1 MiB, with some room for the other fields
export const MAX_MIDI_BYTES = 1024 * 1024 - 4096

// Anyone can pass a URL here, so it must not reach the network of the function.
// The emulator may also load files of this computer.
const agents = createRestrictedAgents(
  (address) =>
    isPublicAddress(address) ||
    (process.env.FUNCTIONS_EMULATOR === "true" && address === "127.0.0.1"),
)

/**
 * Loads a MIDI file of another site, which a browser may not do itself. Every
 * file is downloaded once and kept. Throws when it is not a MIDI file.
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
  // Throws when it can not be read
  new Midi(data)

  const ref = await midis.add({
    url,
    data,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  })
  return ref.get()
}
