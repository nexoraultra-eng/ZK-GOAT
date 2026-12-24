// ============================================
//  SING.JS — YouTube song downloader (MP3)
//  Author : ZK Zihad
//  Usage  : /sing <song name>  or  /sing <YouTube link>
//           /sing -c 5 <song name>  (choose from a list)
//           /sing <song name> -c 10 (flag anywhere)
//  v2.9.47: a bare query sends the best match's FULL
//  song directly (same flow as _music); only -c shows
//  the numbered list. The fast path (zkMedia) races
//  the sources' resolves, streams the ~128kbps full
//  song into the upload, and verifies after the ack.
// ============================================

const { handleRequest, handleReply, handleSearchReaction } = require("./assets/zkMedia.js");

module.exports = {
  config: {
    name: "sing",
    aliases: ["sg"],
    version: "1.1",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Search and download a song from YouTube as MP3"
    },
    shortDescription: "Download a song (MP3)",
    longDescription:
      "Search a song by name or paste a YouTube link, then download the full song as an MP3 audio file. A bare query sends the best match directly; use -c <count> to choose from a numbered list by replying with a number.",
    category: "media",
    guide: {
      en:
        "{pn} <song name> — send the best matching song directly\n" +
        "{pn} -c <count> <song name> — show a list to choose from\n" +
        "{pn} <song name> -c <count> — same, flag after the name\n" +
        "{pn} <YouTube link> — download audio from a link\n" +
        "Example:\n" +
        "  {pn} Tumi Robe Nirobe\n" +
        "  {pn} saiyara -c 10\n" +
        "  {pn} https://youtu.be/dQw4w9WgXcQ"
    }
  },

  onStart: async function ({ args, message, event, commandName, api }) {
    return handleRequest({ type: "audio", args, message, event, commandName, api });
  },

  onReply: async function ({ event, message, Reply, api }) {
    return handleReply({ type: "audio", event, message, Reply, api });
  },

  // React on the search list = next page (same message edited).
  onReaction: async function ({ event, message, Reaction, api }) {
    return handleSearchReaction({ event, message, Reaction, api });
  }
};
