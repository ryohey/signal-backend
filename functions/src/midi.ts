import { getFirestore } from "firebase-admin/firestore"
import * as functions from "firebase-functions/v1"
import { loadMidiFile } from "./api/midi/midi.js"
import { SERVICE_ACCOUNT } from "./serviceAccount.js"

// For editors from before the API had a route for this. They also call it for
// people who are not signed in, who open a link with the address of a file.
export const storeMidiFile = functions
  .runWith({ serviceAccount: SERVICE_ACCOUNT })
  .https.onCall(async ({ midiFileUrl }) => {
    try {
      const { id } = await loadMidiFile(getFirestore(), midiFileUrl)
      return { message: "MIDI file has been stored.", docId: id }
    } catch (error) {
      console.error("An error occurred", error)
      throw new functions.https.HttpsError(
        "internal",
        "An error occurred while processing the MIDI file.",
      )
    }
  })
