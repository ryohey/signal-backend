import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
import * as functions from "firebase-functions/v1"

// Deletes everything that belongs to the person who calls it. The account goes
// last, so that the call can be repeated when something before it failed.
export const deleteAccount = functions.https.onCall(async (_data, context) => {
  const userId = context.auth?.uid
  if (userId === undefined) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "You must be logged in to delete the account.",
    )
  }

  const firestore = getFirestore()
  const snapshots = await Promise.all(
    ["songs", "songData"].map((name) =>
      firestore.collection(name).where("userId", "==", userId).get(),
    ),
  )
  const refs = [
    ...snapshots.flatMap((snapshot) => snapshot.docs.map((doc) => doc.ref)),
    firestore.collection("users").doc(userId),
  ]
  const writer = firestore.bulkWriter()
  const deletions = Promise.all(refs.map((ref) => writer.delete(ref)))
  await Promise.all([deletions, writer.close()])

  await getAuth().deleteUser(userId)
})
