# signal-backend

The backend of [signal](https://github.com/ryohey/signal) and [signal-community](https://github.com/ryohey/signal-community). Everything that is deployed to Firebase lives here.

## Structure

- `functions` - Cloud Functions. `functions/src/api` is one Hono app, deployed as the function `api`.
- `player` - The player that ChatGPT and Claude show in a conversation, see "Songs from AIs". It is built into one file, `functions/assets/player.html`.
- `client` - `@signal-app/api`, which apps use to sign in and to call the API. It hides Firebase from them.
- `firestore.rules`, `firestore.indexes.json` - Older versions of the desktop app still use Firestore directly, so the rules have to stay compatible with them.
- `test` - Tests of the rules and of the functions in their emulator.

## Development

Needs Node 24 (`fnm use` or `nvm use`), pnpm, and Java 21 or later for the emulators.

- `pnpm install`
- `pnpm emulators` - Starts Auth (9099), Firestore (8080) and Functions (5001), and builds the functions again when they change. `pnpm dev` of the editor uses the same ports.
- `pnpm seed` - Adds accounts and songs to the running emulators.
- `pnpm test` - Uses emulators of its own on other ports.
- `pnpm check`, `pnpm typecheck`, `pnpm build`

## API

- `GET /songs?limit=&cursor=` - Published songs, newest first. `nextCursor` is null on the last page.
  - `sort=popular` puts the most played songs first, and `sort=popular-month` the most played ones of the last 30 days, on a single page.
  - `tag=` lists the songs with a tag, newest first.
  - `q=` searches in the names of songs and authors and in tags, newest first. New names and tags are found after a day at most. `songs/search.ts` explains how it works.
- `GET /songs/:id` - One song. Private songs answer 404 to everyone but their owner. Songs that an AI made have no owner, and everyone who knows the ID gets them.
- `GET /songs/:id/midi` - The MIDI file of the song, with the same rule. The header `Song-Updated-At` has its `updatedAt`.
- `POST /songs`, `PUT /songs/:id` - Creates or saves a song of the person who signed in, from a form with `name` and `midi`. Both answer with `updatedAt`. Send it as `ifUpdatedAt` with the next `PUT`, which then answers 409 when somebody else saved the song in the meantime.
- `PUT /songs/:id/details` - Saves the `description` and the `tags` of a song, and answers with them as they were saved. Tags are changed to lower case. Only for the owner.
- `DELETE /songs/:id`, `POST /songs/:id/publish`, `POST /songs/:id/unpublish` - Only for the owner. Others get 404.
- `POST /songs/:id/plays` - Counts a play of a published song.
- `POST /songs/:id/reports` - Reports a published song to the administrators, with a `reason` and a `comment`. Needs an account, and keeps one report per person and song.
- `GET /users/:id` - Name and bio.
- `GET /users/:id/songs?limit=&cursor=` - Published songs of one person, newest first. Someone who looks at their own list also gets the private songs, and the last changed song comes first.
- `PUT /profile` - Saves name and bio of the person who signed in, and copies them to their songs.
- `GET /account` - Whether the person who signed in is an administrator.
- `DELETE /account` - Deletes the account of the person who signed in, with everything that belongs to it.
- `GET /midi?url=` - A MIDI file of another site.
- `GET /sitemap` - The IDs of all published songs and of their authors, with the date of the last change, for the sitemap of the community pages. Up to ten minutes old.
- `GET /config` - What apps load when they start, without waiting for it. For now only the oldest supported version of the desktop app. It is in `functions/src/api/config.ts`.

- `/mcp` - The entrance for AIs, see "Songs from AIs".
- `GET /previews/:id` - A MIDI file for the player in a conversation, which has no account. The address is random and valid for 30 days.
- `GET /connections`, `DELETE /connections/:id` - The AI apps that the person who signed in has connected. Deleting one ends its access at once.
- `GET /access-requests`, `POST /access-requests` - For the page `/connect` of the editor. See "Accounts in AI apps".
- `/oauth/token`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` - Only AI apps call these, through signalmidi.app.

Only for administrators. Others get 403.

- `GET /reports` - Reported songs that are still public, the one with the newest report first.
- `DELETE /songs/:id/reports` - Keeps the song as it is and deletes its reports.
- `POST /songs/:id/hide` - Takes a published song down and deletes its reports. Its owner still sees it with `isHidden`, but gets 403 when publishing it. When the owner deletes it, its ID stays in `hiddenSongs` and can not be used again.
- `POST /songs/:id/unhide` - Makes it public again, unless its owner unpublished it in the meantime.

To make someone an administrator, open Firestore in the Firebase console and add a document to the collection `admins`. Its ID is the user ID of the person, which Authentication shows, and it needs no fields. Delete the document to take the right back.

To hear about reports, make a webhook in the settings of a private Discord channel, and save its address in the document as the string `discordWebhook`. The first report of a song posts there, and later ones only after a decision. Keep the address out of this repository, because everyone who has it can post to the channel. Without it nothing is sent.

The Admin SDK is not limited by `firestore.rules`, so the API itself has to check who may see or change something. Released apps keep calling the API, so add to it and do not change or remove what is there.

## Songs from AIs

People can ask ChatGPT, Claude and others for a song, hear it in the conversation, and open it in the editor. They do not need an account of signal for that. The AI is the composer, and this repository is its instrument: a server of the [Model Context Protocol](https://modelcontextprotocol.io) at `/mcp`, with a player as an [MCP App](https://modelcontextprotocol.io/extensions/apps/overview). It is in `functions/src/api/mcp`.

- `create_song` writes a whole song, `edit_song` changes a part of it, and `get_song` reads it. With an account, `list_songs` lists the songs of the person, and `restore_song` goes back to the version before an edit.
- Songs are JSON (`song.ts`). It has everything that a MIDI file can hold, with the names of the events in the editor. Notes are short arrays, `[tick, duration, noteNumber, velocity]`.
- Without an account they are saved like all other songs, in `songs` and `songData`, but have no owner (`createSharedSong` in `songs/songs.ts`). Their `userId` is empty, so nobody can change, publish or delete them, and they are not in lists, the search or the sitemap. Who knows the ID can read them. Firestore deletes them 30 days after they were made, by a TTL policy on `expiresAt`. Songs of people do not have that field, so never add it to one.
- Every edit of such a song makes a new song with its own ID. So a player in a conversation keeps playing the version that it showed, going back is only a matter of the ID, and two edits can not overwrite each other.
- The AI can also read and edit the published songs of people, by their ID. The original stays as it is, because an edit makes a new song.
- The button "Open in signal" leads to `/edit?song=<ID>`, like the button of the community pages. The editor opens it as a new song, because it does not belong to the person. Saving it there makes a song of their own, which is not deleted after 30 days.
- The player synthesizes the sound itself, with the SoundFont that the editor starts with. It has no audio worklet and no WebAssembly, because hosts do not allow them everywhere.

### Accounts in AI apps

People can connect their account, once for each app. Then the AI saves new songs there, and changes their songs in place. The code is in `functions/src/api/connections`.

- **OAuth 2.1**, as the [specification of MCP](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), Claude and ChatGPT ask for. Firebase Auth can not give access to other apps, so the API does. The app opens `https://signalmidi.app/connect`, where people sign in as in the editor and allow the access.
- **When:** the other tools work without an account. An app asks for one when the AI calls `list_songs` or `restore_song`. Claude and others do that after a 401, and ChatGPT after a special answer of the tool.
- **Apps:** only those of the origins in `APP_ORIGINS` can connect. They describe themselves in a document at the address that is their ID ([Client ID Metadata Document](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)), so nothing is registered here.
- **Tokens** are random and only stored as hashes (`oauthTokens`). An access token is valid for an hour. A refresh token is valid for 180 days and only once, so an app that is used stays connected. When one is used again later, it may be stolen, and the connection ends.
- **Old versions:** `edit_song` and `restore_song` save like the editor does, so both versions are in the history of the song (`songs/versions.ts`), and people see them there. The history keeps the last 50 saves, and those with a name.
- **Two at once:** the AI does not change a song that was saved since it read it, and the editor does not save over a version that it does not know (`ifUpdatedAt`).

- **Player:** it can not sign in, so for a private song it gets an address that nobody can guess (`songs/previews.ts`). It leads to one version in the history. The address ends after 30 days, or with the connection of the app.

#### The account for reviews

ChatGPT and Claude test the app before it gets into their stores, with an account that needs no code from a phone or a mailbox. So one account, `store-review`, has a password. An owner of the project runs `bash scripts/setup-review.sh` in [Cloud Shell](https://shell.cloud.google.com), which prints a new password and stores its hash in Firestore (`settings/review`). As long as there is one, `/connect` has a small button for it.

- Do not turn on the sign-in with passwords of Firebase for this. Anyone could make accounts then, also with the email address of somebody else.
- The first sign-in makes the account. Use it to save some songs there, because the stores ask for an account with content.
- To close it, delete the document `settings/review`. Who is signed in already stays signed in, until the account is deleted in Authentication.

To try it without an AI, run `pnpm emulators` and `npx @modelcontextprotocol/inspector`, and connect to `http://127.0.0.1:5001/signal-9546d/us-central1/api/mcp` (Streamable HTTP).

To try it with an account, also run `pnpm dev` in the signal repository. Its dev server forwards the same addresses as signalmidi.app, so Claude Code can use `http://localhost:3000/mcp`: `claude mcp add --transport http signal-dev http://localhost:3000/mcp`, and then `/mcp` to connect.

To try it in ChatGPT or Claude, they have to reach the emulators. Open a tunnel to port 5001, write its address to `functions/.env.local` as `PUBLIC_API_URL=https://<tunnel>/signal-9546d/us-central1/api`, start `pnpm emulators`, and add that address with `/mcp` at the end as a custom connector. Connecting an account does not work that way, because the addresses for it are on the site. Everyone who knows the address can call the functions while the tunnel is open.

## Client

See [client/README.md](client/README.md). To publish a new version to npm, raise the version in `client/package.json` and merge it. The workflow "CI" publishes it after the deployment.

npm trusts this workflow, so no token is stored ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). The settings of the package on npmjs.com name the repository, the file `ci.yml`, and the action `npm publish`. Rename them there too when they change here.

## Deployment

A merge to `main` deploys the rules, the indexes and the functions, once the checks have passed. To deploy again, run the workflow "CI" by hand. It does not delete functions that were removed from the source. The deployment then fails until they are deleted with `firebase functions:delete`.

To deploy from a computer, use `pnpm run deploy`. `pnpm deploy` is another command of pnpm.

GitHub signs in to Google Cloud without a stored key (Workload Identity Federation). Only the `main` branch of this repository can use the service account. To set it up, an owner of the project runs `bash scripts/setup-deploy.sh` in [Cloud Shell](https://shell.cloud.google.com), and saves what it prints as the repository variable `GCP_WORKLOAD_IDENTITY_PROVIDER`. Without the variable nothing is deployed.

The functions run as the account `functions-runtime`, which may only use Firestore and Firebase Auth. When a function needs another service, give the account the role in `scripts/setup-deploy.sh` and run it again. Only `disableApp` uses the default account, because it has to stop App Engine.

The function `api` runs in 20 instances at most, so that nobody can run up a large bill by calling it all the time. Everything in it shares this limit.

MIDI files of other sites (`midis`) are a cache. Firestore deletes those that nobody has used for 30 days, by the TTL policy in `firestore.indexes.json`.
