// ============================================
//  VIDEO.JS — YouTube video downloader (MP4)
//  Author : ZK Zihad
//  Usage  : /video <video name>  or  /video <YouTube link>
// ============================================

const { handleRequest, handleReply, handleSearchReaction } = require("./assets/zkMedia.js");

module.exports = {
  config: {
    name: "video",
    aliases: ["ytv", "mp4", "vid"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 10,
    role: 0,
    description: {
      en: "Search and download a video from YouTube as MP4"
    },
    shortDescription: "Download a video (MP4)",
    longDescription:
      "Search a video by name or paste a YouTube link, then download it as an MP4 video file. Reply with a number to choose from search results.",
    category: "media",
    guide: {
      en:
        "{pn} <video name> — search and download a video\n" +
        "{pn} <YouTube link> — download video from a link\n" +
        "Example:\n" +
        "  {pn} Bangladesh cricket highlights\n" +
        "  {pn} https://youtu.be/dQw4w9WgXcQ"
    }
  },

  onStart: async function ({ args, message, event, commandName, api }) {
    return handleRequest({ type: "video", args, message, event, commandName, api });
  },

  onReply: async function ({ event, message, Reply, api }) {
    return handleReply({ type: "video", event, message, Reply, api });
  },

  // React on the search list = next page (same message edited).
  onReaction: async function ({ event, message, Reaction, api }) {
    return handleSearchReaction({ event, message, Reaction, api });
  }
};
