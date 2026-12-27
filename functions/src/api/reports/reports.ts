import { type Firestore, Timestamp } from "firebase-admin/firestore"
import { z } from "zod"
import { getSongs, type Song } from "../songs/songs.js"
import { notifyAdmins } from "./notifyAdmins.js"

export const REPORT_REASONS = [
  "copyright",
  "inappropriate",
  "spam",
  "other",
] as const

export type ReportReason = (typeof REPORT_REASONS)[number]

export const reportSchema = z.object({
  reason: z.enum(REPORT_REASONS),
  comment: z.string().trim().max(1000).default(""),
})

const storedSchema = reportSchema.extend({
  songId: z.string(),
  userId: z.string(),
  createdAt: z.instanceof(Timestamp),
})

export interface Report {
  reason: ReportReason
  comment: string
  createdAt: string
}

export interface ReportedSong {
  song: Song
  /** Newest first */
  reports: Report[]
}

const MAX_REPORTS = 200

/** Returns false when there is no such published song */
export const reportSong = async (
  db: Firestore,
  songId: string,
  userId: string,
  report: z.output<typeof reportSchema>,
  post: typeof fetch,
): Promise<boolean> => {
  const [song] = await getSongs(db, [songId])
  if (song === undefined || !song.isPublic) {
    return false
  }
  const reports = db.collection("reports")
  const earlier = await reports.where("songId", "==", songId).limit(1).get()
  // One per person and song, so the same person can not fill the list
  await reports
    .doc(`${songId}_${userId}`)
    .set({ ...report, songId, userId, createdAt: Timestamp.now() })
  // Once per song until there is a decision, which deletes its reports
  if (earlier.empty) {
    await notifyAdmins(db, post, {
      song: { id: songId, name: song.name, authorName: song.author.name },
      ...report,
    })
  }
  return true
}

/** The songs that wait for a decision, the one with the newest report first */
export const listReportedSongs = async (
  db: Firestore,
): Promise<ReportedSong[]> => {
  const { docs } = await db
    .collection("reports")
    .orderBy("createdAt", "desc")
    .limit(MAX_REPORTS)
    .get()
  const reportsOfSongs = new Map<string, Report[]>()
  for (const doc of docs) {
    const result = storedSchema.safeParse(doc.data())
    if (!result.success) {
      console.error(`Unexpected report ${doc.id}: ${result.error.message}`)
      continue
    }
    const { songId, reason, comment, createdAt } = result.data
    const reports = reportsOfSongs.get(songId) ?? []
    reports.push({
      reason,
      comment,
      createdAt: createdAt.toDate().toISOString(),
    })
    reportsOfSongs.set(songId, reports)
  }
  // Leaves out songs that were deleted, or are no longer public
  const songs = await getSongs(db, [...reportsOfSongs.keys()])
  return songs
    .filter((song) => song.isPublic)
    .map((song) => ({ song, reports: reportsOfSongs.get(song.id) ?? [] }))
}

/** Once there is a decision, nobody needs to know who reported the song */
export const deleteReports = async (db: Firestore, songId: string) => {
  const { docs } = await db
    .collection("reports")
    .where("songId", "==", songId)
    .select()
    .get()
  const writer = db.bulkWriter()
  const deletions = Promise.all(docs.map(({ ref }) => writer.delete(ref)))
  await Promise.all([deletions, writer.close()])
}
