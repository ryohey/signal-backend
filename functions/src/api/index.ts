import { getRequestListener } from "@hono/node-server"
import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
import { onRequest } from "firebase-functions/v2/https"
import { SERVICE_ACCOUNT } from "../serviceAccount.js"
import { createApp } from "./app.js"
import type { McpUrls } from "./mcp/server.js"

const REGION = "us-central1"

const SITE = "https://signalmidi.app"

const getUrls = (): McpUrls => {
  const { GCLOUD_PROJECT, FUNCTIONS_EMULATOR, PUBLIC_API_URL } = process.env
  // To try the emulators in ChatGPT or Claude, see the README
  const emulator =
    PUBLIC_API_URL ??
    (FUNCTIONS_EMULATOR === "true"
      ? `http://127.0.0.1:5001/${GCLOUD_PROJECT}/${REGION}/api`
      : undefined)
  if (emulator !== undefined) {
    // Its dev server forwards the same addresses as signalmidi.app
    const site = "http://localhost:3000"
    return {
      api: emulator,
      editor: `${site}/edit`,
      connect: `${site}/connect`,
      issuer: site,
    }
  }
  return {
    api: `https://${REGION}-${GCLOUD_PROJECT}.cloudfunctions.net/api`,
    editor: `${SITE}/edit`,
    connect: `${SITE}/connect`,
    // It forwards the addresses for AI apps, see vercel.json there
    issuer: SITE,
  }
}

let listener: ReturnType<typeof getRequestListener> | null = null

// Everyone can call this, also without an account. The limit keeps the bill low
// when somebody calls it all the time. One instance answers 80 requests at once.
export const api = onRequest(
  { maxInstances: 20, serviceAccount: SERVICE_ACCOUNT },
  (req, res) => {
    // Not at import time, when Firebase is not initialized yet
    listener ??= getRequestListener(
      createApp({ db: getFirestore(), auth: getAuth(), urls: getUrls() }).fetch,
    )
    return listener(req, res)
  },
)
