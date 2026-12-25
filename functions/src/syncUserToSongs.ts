import { getFirestore } from "firebase-admin/firestore"
import * as functions from "firebase-functions/v1"

// Songs hold a copy of the profile of their author
export const syncUserToSongs = functions.firestore
  .document("users/{userId}")
  .onUpdate(async (change, context) => {
    const newValue = change.after.data()
    const userId = context.params.userId

    const songsRef = getFirestore().collection("songs")
    const snapshot = await songsRef.where("userId", "==", userId).get()

    if (snapshot.empty) {
      console.log("No matching documents.")
      return null
    }

    return getFirestore().runTransaction(async (transaction) => {
      for (const doc of snapshot.docs) {
        transaction.update(doc.ref, { user: newValue })
      }
    })
  })
