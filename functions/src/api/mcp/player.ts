import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

// `player` in this repository, built into one file. The path is the same from
// src and from lib.
const PLAYER_URL = new URL("../../../assets/player.html", import.meta.url)

export interface PlayerPage {
  html: string
  /** Changes with the page, because hosts keep a page for each address */
  version: string
}

let page: Promise<PlayerPage> | null = null

export const loadPlayerPage = (): Promise<PlayerPage> => {
  page ??= readFile(PLAYER_URL, "utf8").then((html) => ({
    html,
    version: createHash("sha256").update(html).digest("hex").slice(0, 12),
  }))
  return page
}
