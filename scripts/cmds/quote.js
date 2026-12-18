"use strict";

/**
 * Quote — ZK Bot (by ZK Zihad)
 * Random motivational quote from a local list.
 *
 * Usage: _quote
 */

const { zkBox } = require("./assets/zkBox.js");
const { pickRandom } = require("./assets/zkWeb.js");

const QUOTES = [
  { text: "The only way to do great work is to love what you do.", author: "Steve Jobs" },
  { text: "In the middle of difficulty lies opportunity.", author: "Albert Einstein" },
  { text: "It always seems impossible until it's done.", author: "Nelson Mandela" },
  { text: "Whether you think you can or you think you can't, you're right.", author: "Henry Ford" },
  { text: "The future depends on what you do today.", author: "Mahatma Gandhi" },
  { text: "Knowledge speaks, but wisdom listens.", author: "Jimi Hendrix" },
  { text: "Imagination is more important than knowledge.", author: "Albert Einstein" },
  { text: "Happiness depends upon ourselves.", author: "Aristotle" },
  { text: "The journey of a thousand miles begins with one step.", author: "Lao Tzu" },
  { text: "That which does not kill us makes us stronger.", author: "Friedrich Nietzsche" },
  { text: "If you tell the truth, you don't have to remember anything.", author: "Mark Twain" },
  { text: "To live is the rarest thing in the world. Most people exist, that is all.", author: "Oscar Wilde" },
  { text: "Without music, life would be a mistake.", author: "Friedrich Nietzsche" },
  { text: "It is never too late to be what you might have been.", author: "George Eliot" },
  { text: "Everything you can imagine is real.", author: "Pablo Picasso" },
  { text: "The best way to predict the future is to invent it.", author: "Alan Kay" },
  { text: "I have not failed. I've just found 10,000 ways that won't work.", author: "Thomas A. Edison" },
  { text: "No one can make you feel inferior without your consent.", author: "Eleanor Roosevelt" },
  { text: "Do what you can, with what you have, where you are.", author: "Theodore Roosevelt" },
  { text: "Try to be a rainbow in someone's cloud.", author: "Maya Angelou" },
  { text: "Spread love everywhere you go.", author: "Mother Teresa" },
  { text: "The only thing we have to fear is fear itself.", author: "Franklin D. Roosevelt" },
  { text: "Darkness cannot drive out darkness; only light can do that.", author: "Martin Luther King Jr." },
  { text: "Injustice anywhere is a threat to justice everywhere.", author: "Martin Luther King Jr." },
  { text: "Education is the most powerful weapon which you can use to change the world.", author: "Nelson Mandela" },
  { text: "A room without books is like a body without a soul.", author: "Marcus Tullius Cicero" },
  { text: "Be yourself; everyone else is already taken.", author: "Oscar Wilde" },
  { text: "Knowing yourself is the beginning of all wisdom.", author: "Aristotle" },
  { text: "The mind is not a vessel to be filled, but a fire to be kindled.", author: "Plutarch" },
  { text: "What we achieve inwardly will change outer reality.", author: "Plutarch" },
  { text: "Life is what happens when you're busy making other plans.", author: "John Lennon" },
  { text: "In three words I can sum up everything I've learned about life: it goes on.", author: "Robert Frost" },
  { text: "A friend is someone who knows all about you and still loves you.", author: "Elbert Hubbard" },
  { text: "Do not dwell in the past, do not dream of the future, concentrate the mind on the present moment.", author: "Buddha" },
  { text: "Success is not final, failure is not fatal: it is the courage to continue that counts.", author: "Winston Churchill" },
  { text: "Simplicity is the ultimate sophistication.", author: "Leonardo da Vinci" },
  { text: "Small progress every day beats waiting for a perfect day.", author: "ZK Bot" },
  { text: "Believe in yourself, and the path will form itself.", author: "ZK Bot" },
  { text: "Don't stop when hardship comes; that's where learning begins.", author: "ZK Bot" },
  { text: "Today's small effort can bring a big result tomorrow.", author: "ZK Bot" },
  { text: "Even when you feel low, don't think little of yourself; you are trying, and that matters.", author: "ZK Bot" },
  { text: "There is no shortcut to success, but there is regular effort.", author: "ZK Bot" },
  { text: "Being a good person is also a big achievement.", author: "ZK Bot" },
  { text: "Respect your time, and time will respect you.", author: "ZK Bot" }
];

function randomQuote(random = Math.random) {
  return pickRandom(QUOTES, random);
}

function formatQuote(quote) {
  return zkBox({
    title: "Quote",
    icon: "💬",
    sections: [
      { lines: [`“${quote.text}”`] },
      { lines: [{ label: "Author", value: quote.author }] }
    ]
  });
}

async function run(ctx, deps = {}) {
  return ctx.message.reply(formatQuote(randomQuote(deps.random || Math.random)));
}

module.exports = {
  config: {
    name: "quote",
    aliases: ["quotes", "motivation"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 3,
    role: 0,
    description: {
      en: "Get a random motivational quote"
    },
    shortDescription: "Random motivational quote",
    longDescription:
      "Get a random motivational quote with author from ZK Bot's local quote list.",
    category: "fun",
    guide: {
      en: "{pn} — random quote"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { QUOTES, randomQuote, formatQuote, run }
};
