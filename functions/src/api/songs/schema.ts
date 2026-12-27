import { Timestamp } from "firebase-admin/firestore"
import { z } from "zod"

// The editor in the signal repository writes these documents. Fields that are
// not used here are left out.

const timestamp = z.instanceof(Timestamp)

/**
 * The userId of songs that belong to nobody, see createSharedSong. It is no
 * valid user ID, so nobody can be signed in with it.
 */
export const NO_OWNER = ""

export const songSchema = z.object({
  name: z.string(),
  userId: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  // Set to null when a song is unpublished
  publishedAt: timestamp.nullish(),
  isPublic: z.boolean().nullish(),
  playCount: z.number().nullish(),
  // Set while an administrator hides the song. firestore.rules keep the owner
  // from changing it.
  hiddenAt: timestamp.nullish(),
  // Only saveDetails writes these, firestore.rules keep the owner from it
  description: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  // Copy of the profile of the author, added when the song is published
  user: z.object({ name: z.string() }).nullish(),
})

export const songDataSchema = z.object({
  userId: z.string(),
  isPublic: z.boolean().nullish(),
  data: z.instanceof(Uint8Array),
})
