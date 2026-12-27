// Stands in for the decoder of compressed SoundFonts. It is WebAssembly, which
// hosts do not allow, and the SoundFont of the player is not compressed.
export const StbVorbis = {
  ready: Promise.resolve(),
  decode: () => {
    throw new Error("Compressed SoundFonts are not supported")
  },
}
