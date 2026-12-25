import { getRequestListener } from "@hono/node-server"
import { getAuth } from "firebase-admin/auth"
import { getFirestore } from "firebase-admin/firestore"
import { onRequest } from "firebase-functions/v2/https"
import { createApp } from "./app.js"

let listener: ReturnType<typeof getRequestListener> | null = null

export const api = onRequest((req, res) => {
  // Not at import time, when Firebase is not initialized yet
  listener ??= getRequestListener(
    createApp({ db: getFirestore(), auth: getAuth() }).fetch,
  )
  return listener(req, res)
})
