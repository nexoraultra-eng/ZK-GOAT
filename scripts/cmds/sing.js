// ============================================
//  SING.JS — YouTube song downloader (MP3)
//  Author : ZK Zihad
//  Usage  : /sing <song name>  or  /sing <YouTube link>
// ============================================

const { handleRequest, handleReply } = require("./assets/zkMedia.js");

module.exports = {
  config: {
    name: "sing",
    aliases: ["song", "mp3"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Search and download a song from YouTube as MP3"
    },
    shortDescription: "Download a song (MP3)",
    longDescription:
      "Search a song by name or paste a YouTube link, then download it as an MP3 audio file. Reply with a number to choose from search results.",
    category: "media",
    guide: {
      en:
        "{pn} <song name> — search and download a song\n" +
        "{pn} <YouTube link> — download audio from a link\n" +
        "Example:\n" +
        "  {pn} Tumi Robe Nirobe\n" +
        "  {pn} https://youtu.be/dQw4w9WgXcQ"
    }
  },

  onStart: async function ({ args, message, event, commandName, api }) {
    return handleRequest({ type: "audio", args, message, event, commandName, api });
  },

  onReply: async function ({ event, message, Reply, api }) {
    return handleReply({ type: "audio", event, message, Reply, api });
  }
};
