import { initializeApp } from "firebase-admin/app"

initializeApp()

export { deleteAccount } from "./account.js"
export { api } from "./api/index.js"
export { disableApp } from "./budget.js"
export { storeMidiFile } from "./midi.js"
export { syncUserToSongs } from "./syncUserToSongs.js"
