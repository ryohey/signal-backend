import type { Firestore } from "firebase-admin/firestore"
import type { ReportReason } from "./reports.js"

const ORIGIN = "https://signalmidi.app"
const TIMEOUT = 5000

const REASONS: Record<ReportReason, string> = {
  copyright: "Someone else's music, without permission",
  inappropriate: "Offensive name or content",
  spam: "Spam",
  other: "Something else",
}

export interface Notice {
  song: { id: string; name: string; authorName: string | null }
  reason: ReportReason
  comment: string
}

/** Strangers write the names and comments, so no links or formatting */
const escapeMarkdown = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, "\\$&")

const toMessage = ({ song, reason, comment }: Notice) => {
  const name = song.name.slice(0, 200) || "Untitled song"
  const author = song.authorName?.slice(0, 100) || "Unknown"
  return {
    embeds: [
      {
        title: "A song was reported",
        url: `${ORIGIN}/songs/${song.id}`,
        description: [
          `**${escapeMarkdown(name)}** by ${escapeMarkdown(author)}`,
          REASONS[reason],
          ...(comment === "" ? [] : [escapeMarkdown(comment)]),
          `[All reports](${ORIGIN}/reports)`,
        ].join("\n\n"),
      },
    ],
    // Nobody can make this ring a whole server
    allowed_mentions: { parse: [] },
  }
}

const isDiscordWebhook = (value: unknown): value is string =>
  typeof value === "string" &&
  value.startsWith("https://discord.com/api/webhooks/")

/**
 * Posts to the Discord channel of every administrator who has a
 * `discordWebhook` in their document. The report is saved already, so this
 * never throws.
 */
export const notifyAdmins = async (
  db: Firestore,
  post: typeof fetch,
  notice: Notice,
) => {
  try {
    const { docs } = await db.collection("admins").get()
    const webhooks = docs
      .map((doc) => doc.get("discordWebhook"))
      .filter(isDiscordWebhook)
    await Promise.all(
      webhooks.map(async (webhook) => {
        const res = await post(webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(toMessage(notice)),
          signal: AbortSignal.timeout(TIMEOUT),
        })
        if (!res.ok) {
          throw new Error(`Discord answered ${res.status}`)
        }
      }),
    )
  } catch (e) {
    // Without the address, because everyone who has it can post there
    console.error(
      `Failed to notify the administrators: ${e instanceof Error ? e.message : "unknown error"}`,
    )
  }
}
