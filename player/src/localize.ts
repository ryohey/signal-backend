const en = {
  open: "Open in signal",
  play: "Play",
  pause: "Pause",
  position: "Position",
  writing: "Writing the song…",
  loadingSounds: "Loading the instruments…",
  untitled: "Untitled",
  failed: "The song could not be made.",
  loadFailed:
    "The song could not be loaded. Songs made here are deleted after 30 days.",
  playFailed: "The instruments could not be loaded. Try again.",
}

export type Strings = typeof en

const ja: Strings = {
  open: "signalで開く",
  play: "再生",
  pause: "一時停止",
  position: "再生位置",
  writing: "曲を書いています…",
  loadingSounds: "音源を読み込んでいます…",
  untitled: "無題",
  failed: "曲を作れませんでした。",
  loadFailed: "曲を読み込めませんでした。ここで作った曲は30日で消えます。",
  playFailed: "音源を読み込めませんでした。もう一度お試しください。",
}

const fr: Strings = {
  open: "Ouvrir dans signal",
  play: "Lecture",
  pause: "Pause",
  position: "Position",
  writing: "Écriture du morceau…",
  loadingSounds: "Chargement des instruments…",
  untitled: "Sans titre",
  failed: "Le morceau n’a pas pu être créé.",
  loadFailed:
    "Le morceau n’a pas pu être chargé. Les morceaux créés ici sont supprimés après 30 jours.",
  playFailed: "Les instruments n’ont pas pu être chargés. Réessayez.",
}

const zhHans: Strings = {
  open: "在 signal 中打开",
  play: "播放",
  pause: "暂停",
  position: "播放位置",
  writing: "正在创作…",
  loadingSounds: "正在加载音色…",
  untitled: "未命名",
  failed: "无法创建歌曲。",
  loadFailed: "无法加载歌曲。在此创建的歌曲会在 30 天后删除。",
  playFailed: "无法加载音色，请重试。",
}

const zhHant: Strings = {
  open: "在 signal 中開啟",
  play: "播放",
  pause: "暫停",
  position: "播放位置",
  writing: "正在創作…",
  loadingSounds: "正在載入音色…",
  untitled: "未命名",
  failed: "無法建立歌曲。",
  loadFailed: "無法載入歌曲。在此建立的歌曲會在 30 天後刪除。",
  playFailed: "無法載入音色，請再試一次。",
}

/** The languages of the editor. English for all others. */
export const getStrings = (locale: string): Strings => {
  const { language, script } = new Intl.Locale(locale).maximize()
  switch (language) {
    case "ja":
      return ja
    case "fr":
      return fr
    case "zh":
      return script === "Hant" ? zhHant : zhHans
    default:
      return en
  }
}
