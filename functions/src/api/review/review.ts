import { createHash, timingSafeEqual } from "node:crypto"
import type { Auth } from "firebase-admin/auth"
import type { Firestore } from "firebase-admin/firestore"

// The stores of ChatGPT and Claude test an app with an account that needs no
// code from a phone or a mailbox. Google, GitHub and Apple can not promise that,
// so one account has a password. scripts/setup-review.sh sets it.
//
// This is not the sign-in with passwords of Firebase. With that, anyone could
// make accounts, also with the email address of somebody else.

/** The only account that the password leads to */
export const REVIEW_USER_ID = "store-review"

const getPasswordHash = async (db: Firestore): Promise<string | null> => {
  const hash = (await db.doc("settings/review").get()).get("passwordHash")
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? hash : null
}

/** Whether there is a password at the moment */
export const isReviewOpen = async (db: Firestore) =>
  (await getPasswordHash(db)) !== null

/** Returns a token to sign in with, or null when the password is wrong */
export const signInForReview = async (
  db: Firestore,
  auth: Pick<Auth, "createCustomToken">,
  password: string,
): Promise<string | null> => {
  const expected = await getPasswordHash(db)
  if (expected === null) {
    return null
  }
  // The script makes the password from 24 random bytes, so it can not be
  // guessed, and a plain hash is enough
  const actual = createHash("sha256").update(password).digest()
  return timingSafeEqual(actual, Buffer.from(expected, "hex"))
    ? await auth.createCustomToken(REVIEW_USER_ID)
    : null
}
