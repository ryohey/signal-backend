import { initializeApp } from "firebase/app"
import { hc } from "hono/client"
import type { AppType } from "../../functions/src/api/app.js"
import { createAuth } from "./auth.js"

export {
  type Account,
  type Credential,
  SignInError,
  type SignInErrorReason,
  type SignInProvider,
} from "./auth.js"

export interface ClientOptions {
  firebaseConfig: { apiKey: string; authDomain: string; projectId: string }
  /** Uses the emulators on this host, for example "localhost" */
  emulatorHost?: string | undefined
}

const REGION = "us-central1"

/** Create one per page. It keeps people signed in between visits. */
export const createClient = ({
  firebaseConfig,
  emulatorHost,
}: ClientOptions) => {
  const { projectId } = firebaseConfig
  const { getIdToken, ...auth } = createAuth(
    // With the default name, so that accounts from before are still signed in
    initializeApp(firebaseConfig),
    emulatorHost === undefined ? null : `http://${emulatorHost}:9099`,
  )

  const api = hc<AppType>(
    emulatorHost === undefined
      ? `https://${REGION}-${projectId}.cloudfunctions.net/api`
      : `http://${emulatorHost}:5001/${projectId}/${REGION}/api`,
    {
      headers: async (): Promise<Record<string, string>> => {
        const token = await getIdToken()
        return token === null ? {} : { Authorization: `Bearer ${token}` }
      },
    },
  )

  return { api, auth }
}

export type Client = ReturnType<typeof createClient>
