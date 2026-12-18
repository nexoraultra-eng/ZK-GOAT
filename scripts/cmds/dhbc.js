/**
 * DHBC (Catch the Word) — ZK Bot v2 (by ZK Zihad)
 * Fully local emoji word-guess game — no external API, never goes down.
 * Guess the word from emoji clues by replying to the bot message.
 */

const QUESTIONS = [
  { emoji: "🍎📱", answer: "iphone", hint: "Apple's phone" },
  { emoji: "🌧️☔", answer: "rain", hint: "Falls from the sky" },
  { emoji: "🐯👑", answer: "tiger", hint: "King of the jungle (animal)" },
  { emoji: "⚽🏆", answer: "football", hint: "The World Cup game" },
  { emoji: "🍔🍟", answer: "burger", hint: "Fast food" },
  { emoji: "🚀🌕", answer: "moon", hint: "Stays in the night sky" },
  { emoji: "🎸🎵", answer: "guitar", hint: "An instrument you strum" },
  { emoji: "🐘🌴", answer: "elephant", hint: "A big animal with a trunk" },
  { emoji: "☕🌅", answer: "coffee", hint: "Drunk in the morning" },
  { emoji: "🏏🇧🇩", answer: "cricket", hint: "Bangladesh's favourite game" },
  { emoji: "🍕🇮🇹", answer: "pizza", hint: "Food from Italy" },
  { emoji: "🦁🌍", answer: "lion", hint: "A big cat with a mane" },
  { emoji: "✈️🌍", answer: "airplane", hint: "Flies through the sky" },
  { emoji: "📚🎓", answer: "school", hint: "A place to study" },
  { emoji: "🍌🐒", answer: "banana", hint: "A monkey's favourite food" },
  { emoji: "❄️⛄", answer: "snow", hint: "Falls in cold countries" },
  { emoji: "🚗💨", answer: "car", hint: "Runs on the road" },
  { emoji: "🎂🎉", answer: "birthday", hint: "The day you were born" },
  { emoji: "🐟🌊", answer: "fish", hint: "Lives in water" },
  { emoji: "🌻☀️", answer: "sunflower", hint: "A flower that faces the sun" },
  { emoji: "🍦🌞", answer: "icecream", hint: "Eaten in hot weather" },
  { emoji: "⌚⏰", answer: "watch", hint: "Worn on the wrist; shows the time" },
  { emoji: "🚂🛤️", answer: "train", hint: "Runs on rail tracks" },
  { emoji: "🦋🌸", answer: "butterfly", hint: "A colourful flying insect" },
  { emoji: "🍓🍰", answer: "strawberry", hint: "A red fruit" }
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
        + "Reply to this message with your answer!"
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
      return message.reply("⚠️ You are not the player for this question. Use /dhbc to start your own question.");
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
      return message.reply(`🎉 Congratulations! Correct answer: "${wordcomplete}"\n🏆 You won a ${reward || 1000}$ reward!`);
    }
    return message.reply("⚠️ Wrong answer! Try again.");
  }
};
