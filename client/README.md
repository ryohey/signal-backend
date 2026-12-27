# @signal-app/api

Signs people in to [signal](https://github.com/ryohey/signal) and calls the API of [signal-backend](https://github.com/ryohey/signal-backend) with typed routes ([Hono RPC](https://hono.dev/docs/guides/rpc)). It hides Firebase from the apps.

```ts
import { createClient } from "@signal-app/api"

const client = createClient({
  firebaseConfig: { apiKey, authDomain, projectId },
  // Only in development
  emulatorHost: "localhost",
})

// When the buttons to sign in appear. Without it the window stays empty longer
client.auth.prepareSignIn()
// Right in the click handler, or the browser blocks the window
await client.auth.signIn("google")
const res = await client.api.songs.$get({ query: {} })
```

The ID token is sent with every call when someone is signed in.

A desktop app can not open the window of a provider itself. A web page opens it with `auth.requestCredential`, hands the result to the app, and the app calls `auth.signInWithCredential`.

`auth.signInWithToken` is only for the reviewers of the app stores, see "The account for reviews" in the README of the repository.

`client.watchSong(id, onSaved, onError)` tells when a song of the person was saved somewhere else, for example by an AI app. It listens to Firestore, which it only loads then.
