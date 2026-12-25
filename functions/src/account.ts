import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
import * as functions from "firebase-functions/v1"
import { deleteUser } from "./api/users/users.js"

// For editors from before the API had a route for this
export const deleteAccount = functions.https.onCall(async (_data, context) => {
  const userId = context.auth?.uid
  if (userId === undefined) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "You must be logged in to delete the account.",
    )
  }
  await deleteUser(getFirestore(), getAuth(), userId)
})
