import type { Firestore } from "firebase-admin/firestore"
import { z } from "zod"

const MAX_TAGS = 10

/** The same tag in every spelling: "#Casio " and "ｃａｓｉｏ" are "casio" */
export const tagSchema = z
  .string()
  .transform((tag) =>
    tag
      .normalize("NFKC")
      .toLowerCase()
      .replace(/^[#\s]+/, "")
      .replace(/\s+/g, " ")
      .trim(),
  )
  .pipe(z.string().min(1).max(30))

export const detailsSchema = z.object({
  description: z.string().trim().max(2000),
  tags: z
    .array(tagSchema)
    .transform((tags) => [...new Set(tags)])
    .pipe(z.array(z.string()).max(MAX_TAGS)),
})

export type SongDetails = z.output<typeof detailsSchema>

/**
 * Changes nothing else, so a song that an administrator took down stays that
 * way. Returns false when there is no such song, or it belongs to somebody else.
 */
export const saveDetails = (
  db: Firestore,
  id: string,
  userId: string,
  { description, tags }: SongDetails,
): Promise<boolean> =>
  db.runTransaction(async (transaction) => {
    const ref = db.collection("songs").doc(id)
    if ((await transaction.get(ref)).get("userId") !== userId) {
      return false
    }
    // updatedAt stays, because the music did not change
    transaction.update(ref, { description, tags })
    return true
  })
