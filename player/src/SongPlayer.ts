import {
  type BasicMIDI,
  SoundBankLoader,
  SpessaSynthProcessor,
  SpessaSynthSequencer,
} from "spessasynth_core"

// The one that the editor starts with
const SOUND_FONT_URL =
  "https://cdn.jsdelivr.net/gh/ryohey/signal@4569a31/public/A320U.sf2"

/** What the synthesizer renders at once */
const BLOCK = 128
/** 0.2 seconds, short enough to keep the page smooth */
const CHUNK_BLOCKS = 70
/**
 * Seconds that are rendered ahead. Browsers run timers of hidden pages only
 * once a second.
 */
const AHEAD = 1.5
const TIMER_MS = 100
/** Seconds after the last note, for its sound to end */
const TAIL = 2

/**
 * Plays a song with a synthesizer on the main thread. An audio worklet would be
 * the usual way, but hosts do not allow every page to load its module.
 */
export class SongPlayer {
  private context: AudioContext | null = null
  private engine: Promise<SpessaSynthSequencer> | null = null
  private output: GainNode | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  /** Counts up with every start and stop, so that an old one can notice */
  private session = 0
  /** Where the song is while nothing plays */
  private position = 0
  /** The time of the context at which second 0 of the song was or would be */
  private origin = 0

  constructor(
    private readonly midi: BasicMIDI,
    private readonly onEnd: () => void,
  ) {}

  /** Seconds from the start of the song */
  get currentTime() {
    const { context, output, origin, position } = this
    return context === null || output === null
      ? position
      : Math.min(Math.max(context.currentTime - origin, position), this.end)
  }

  private get end() {
    return this.midi.duration
  }

  /**
   * Has to be called right in the handler of a click, because browsers only
   * allow sound then. Resolves when the song starts.
   */
  async play(from = this.position) {
    this.stop()
    this.position = from >= this.end ? 0 : from
    const session = this.session
    this.context ??= new AudioContext()
    const { context } = this
    void context.resume()

    this.engine ??= this.createEngine(context.sampleRate).catch((e) => {
      // Try again with the next click
      this.engine = null
      throw e
    })
    const sequencer = await this.engine
    // Stopped, or started from another place, while it was loading
    if (session === this.session) {
      this.start(context, sequencer)
    }
  }

  pause() {
    this.position = this.currentTime
    this.stop()
  }

  private stop() {
    this.session++
    clearInterval(this.timer)
    const { context, output } = this
    if (context !== null && output !== null) {
      // Cut off at once it would click
      output.gain.setTargetAtTime(0, context.currentTime, 0.01)
      setTimeout(() => output.disconnect(), 100)
    }
    this.output = null
  }

  private start(context: AudioContext, sequencer: SpessaSynthSequencer) {
    const { synth } = sequencer
    synth.stopAll(true)
    sequencer.play()
    sequencer.currentTime = this.position

    const output = context.createGain()
    output.connect(context.destination)
    this.output = output
    const startTime = context.currentTime + 0.05
    this.origin = startTime - this.position

    const length = CHUNK_BLOCKS * BLOCK
    const frames = Math.ceil(
      (this.end + TAIL - this.position) * context.sampleRate,
    )
    let rendered = 0
    const render = () => {
      const at = startTime + rendered / context.sampleRate
      const buffer = context.createBuffer(2, length, context.sampleRate)
      const left = buffer.getChannelData(0)
      const right = buffer.getChannelData(1)
      for (let i = 0; i < length; i += BLOCK) {
        sequencer.processTick()
        synth.process(left, right, i, BLOCK)
      }
      rendered += length
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(output)
      source.start(Math.max(at, context.currentTime))
    }
    const update = () => {
      while (
        rendered < frames &&
        startTime + rendered / context.sampleRate < context.currentTime + AHEAD
      ) {
        render()
      }
      if (context.currentTime >= startTime + frames / context.sampleRate) {
        this.position = 0
        this.stop()
        this.onEnd()
      }
    }
    update()
    this.timer = setInterval(update, TIMER_MS)
  }

  private async createEngine(sampleRate: number) {
    const res = await fetch(SOUND_FONT_URL)
    if (!res.ok) {
      throw new Error(`The SoundFont answered ${res.status}`)
    }
    const synth = new SpessaSynthProcessor(sampleRate)
    synth.soundBankManager.addSoundBank(
      SoundBankLoader.fromArrayBuffer(await res.arrayBuffer()),
      "main",
    )
    const sequencer = new SpessaSynthSequencer(synth)
    sequencer.skipToFirstNoteOn = false
    sequencer.loopCount = 0
    sequencer.loadNewSongList([this.midi])
    return sequencer
  }
}
