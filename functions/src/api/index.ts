import { getRequestListener } from "@hono/node-server"
import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
import { onRequest } from "firebase-functions/v2/https"
import { createApp } from "./app.js"
import type { McpUrls } from "./mcp/server.js"

const REGION = "us-central1"

const EDITOR_URL = "https://signalmidi.app/edit"

const getUrls = (): McpUrls => {
  const { GCLOUD_PROJECT, FUNCTIONS_EMULATOR, PUBLIC_API_URL } = process.env
  // To try the emulators in ChatGPT or Claude, see the README
  if (PUBLIC_API_URL !== undefined) {
    return { api: PUBLIC_API_URL, editor: EDITOR_URL }
  }
  return FUNCTIONS_EMULATOR === "true"
    ? {
        api: `http://127.0.0.1:5001/${GCLOUD_PROJECT}/${REGION}/api`,
        editor: "http://localhost:3000/edit",
      }
    : {
        api: `https://${REGION}-${GCLOUD_PROJECT}.cloudfunctions.net/api`,
        editor: EDITOR_URL,
      }
}

let listener: ReturnType<typeof getRequestListener> | null = null

// Everyone can call this, also without an account. The limit keeps the bill low
// when somebody calls it all the time. One instance answers 80 requests at once.
export const api = onRequest({ maxInstances: 20 }, (req, res) => {
  // Not at import time, when Firebase is not initialized yet
  listener ??= getRequestListener(
    createApp({ db: getFirestore(), auth: getAuth(), urls: getUrls() }).fetch,
  )
  return listener(req, res)
})
