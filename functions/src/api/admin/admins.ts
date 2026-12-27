import type { Firestore } from "firebase-admin/firestore"

/**
 * Administrators have a document in `admins` with their user ID as its ID. They
 * are added by hand in the Firebase console, and no client can write there.
 */
export const isAdmin = async (db: Firestore, userId: string | null) =>
  userId !== null && (await db.collection("admins").doc(userId).get()).exists
