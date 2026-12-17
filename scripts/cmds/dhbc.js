/**
 * DHBC (Catch the Word) — ZK Bot v2 (by ZK Zihad)
 * Fully local emoji word-guess game — no external API, never goes down.
 * Guess the word from emoji clues by replying to the bot message.
 */

const QUESTIONS = [
  { emoji: "🍎📱", answer: "iphone", hint: "Apple er phone" },
  { emoji: "🌧️☔", answer: "rain", hint: "Akash theke pore" },
  { emoji: "🐯👑", answer: "tiger", hint: "Jungle er raja (poshu)" },
  { emoji: "⚽🏆", answer: "football", hint: "World cup er khela" },
  { emoji: "🍔🍟", answer: "burger", hint: "Fast food" },
  { emoji: "🚀🌕", answer: "moon", hint: "Raat er akashe thake" },
  { emoji: "🎸🎵", answer: "guitar", hint: "Bajna bajano hoy" },
  { emoji: "🐘🌴", answer: "elephant", hint: "Boro poshu, shur ache" },
  { emoji: "☕🌅", answer: "coffee", hint: "Shokal e khawa hoy" },
  { emoji: "🏏🇧🇩", answer: "cricket", hint: "Bangladesh er priyo khela" },
  { emoji: "🍕🇮🇹", answer: "pizza", hint: "Italy er khabar" },
  { emoji: "🦁🌍", answer: "lion", hint: "Singho" },
  { emoji: "✈️🌍", answer: "airplane", hint: "Akash diye ure" },
  { emoji: "📚🎓", answer: "school", hint: "Porashona korar jayga" },
  { emoji: "🍌🐒", answer: "banana", hint: "Banor er priyo khabar" },
  { emoji: "❄️⛄", answer: "snow", hint: "Thanda deshe pore" },
  { emoji: "🚗💨", answer: "car", hint: "Rasta diye chole" },
  { emoji: "🎂🎉", answer: "birthday", hint: "Jonmodin" },
  { emoji: "🐟🌊", answer: "fish", hint: "Pani te thake" },
  { emoji: "🌻☀️", answer: "sunflower", hint: "Shurjomukhi ful" },
  { emoji: "🍦🌞", answer: "icecream", hint: "Gormi te khawa hoy" },
  { emoji: "⌚⏰", answer: "watch", hint: "Haat e pore, time dekha jay" },
  { emoji: "🚂🛤️", answer: "train", hint: "Rail line diye chole" },
  { emoji: "🦋🌸", answer: "butterfly", hint: "Projapoti" },
  { emoji: "🍓🍰", answer: "strawberry", hint: "Laal fol" }
];

function maskAnswer(answer) {
  return answer.split("").map(() => "█").join(" ");
}

module.exports = {
  config: {
    name: "dhbc",
    version: "2.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Play catch-the-word: guess the word from emoji clues"
    },
    category: "game",
    guide: {
      en: "{pn} — start a new question. Reply to the bot message with your answer."
    },
    envConfig: {
      reward: 1000
    }
  },

  onStart: async function ({ message, event, commandName, envConfig }) {
    const q = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
    const reward = envConfig?.reward || 1000;

    message.reply({
      body:
        "🎮 Catch The Word!\n"
        + "━━━━━━━━━━━━━━━━━━━━\n"
        + `Emoji clue: ${q.emoji}\n`
        + `Word: ${maskAnswer(q.answer)} (${q.answer.length} letters)\n`
        + `💡 Hint: ${q.hint}\n`
        + `🏆 Reward: ${reward}$\n\n`
        + "Ei message e reply diye answer dao!"
    }, (err, info) => {
      if (err || !info) return;
      global.GoatBot.onReply.set(info.messageID, {
        commandName,
        messageID: info.messageID,
        author: event.senderID,
        wordcomplete: q.answer,
        reward
      });
    });
  },

  onReply: async function ({ event, message, Reply, usersData }) {
    const { author, wordcomplete, reward } = Reply;
    if (event.senderID !== author) {
      return message.reply("⚠️ Tumi ei question er player na. Nijer question start korte /dhbc dao.");
    }
    const guess = (event.body || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!guess) return;

    if (guess === wordcomplete.toLowerCase()) {
      try {
        const user = await usersData.get(event.senderID);
        const money = (user?.money || 0) + (reward || 1000);
        await usersData.set(event.senderID, { money });
      } catch (_) {}
      global.GoatBot.onReply.delete(Reply.messageID);
      return message.reply(`🎉 Congratulations! Sothik answer: "${wordcomplete}"\n🏆 Tumi ${reward || 1000}$ reward peyecho!`);
    }
    return message.reply("⚠️ Vul answer! Abar try koro.");
  }
};
