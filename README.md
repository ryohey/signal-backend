# signal-backend

The backend of [signal](https://github.com/ryohey/signal) and [signal-community](https://github.com/ryohey/signal-community). Everything that is deployed to Firebase lives here.

## Structure

- `functions` - Cloud Functions. `functions/src/api` is one Hono app, deployed as the function `api`.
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
- `GET /songs/:id` - One song. Private songs answer 404 to everyone but their owner.
- `GET /songs/:id/midi` - The MIDI file of the song, with the same rule.
- `POST /songs`, `PUT /songs/:id` - Creates or saves a song of the person who signed in, from a form with `name` and `midi`.
- `DELETE /songs/:id`, `POST /songs/:id/publish`, `POST /songs/:id/unpublish` - Only for the owner. Others get 404.
- `POST /songs/:id/plays` - Counts a play of a published song.
- `GET /users/:id` - Name and bio.
- `GET /users/:id/songs?limit=&cursor=` - Published songs of one person, newest first. Someone who looks at their own list also gets the private songs, and the last changed song comes first.
- `PUT /profile` - Saves name and bio of the person who signed in, and copies them to their songs.
- `DELETE /account` - Deletes the account of the person who signed in, with everything that belongs to it.
- `GET /midi?url=` - A MIDI file of another site.
- `GET /desktop` - The oldest version of the desktop app that is supported.

The Admin SDK is not limited by `firestore.rules`, so the API itself has to check who may see or change something. Released apps keep calling the API, so add to it and do not change or remove what is there.

## Client

See [client/README.md](client/README.md). To publish a new version to npm, raise the version in `client/package.json`, merge it, and run `pnpm --filter @signal-app/api publish` on `main` (`npm login` first).

## Deployment

`pnpm run deploy` deploys the rules, the indexes and the functions. `pnpm deploy` is another command of pnpm.

MIDI files of other sites (`midis`) are a cache. Firestore deletes those that nobody has used for 30 days, by the TTL policy in `firestore.indexes.json`.
