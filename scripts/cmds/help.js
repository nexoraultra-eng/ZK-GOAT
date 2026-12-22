const { getPrefix } = global.utils;
const { commands, aliases } = global.GoatBot;

const MAX_HELP_LINE_WIDTH = 34;
const MAX_HELP_MESSAGE_CHARS = 3500;

// v2.9.64: the list is one box per category, the style ZK
// Zihad pointed at in his screenshot (2026-12-19 18:44
// +06): a "╭─『 CATEGORY 』" header, the category's command
// names flowing joined with " • " (no columns), and a
// "╰─◇" footer. Names wrap onto the next "│ " line only
// when a line would pass the mobile width cap, so every
// line stays inside the chat bubble.
function formatCategoryBox(cat, names) {
	const list = [...names].sort();
	const lines = [`╭─『 ${cat} 』`];

	let line = "";
	for (const name of list) {
		const candidate = line ? `${line} • ${name}` : `│ ${name}`;
		if (line && candidate.length > MAX_HELP_LINE_WIDTH) {
			lines.push(line);
			line = `│ ${name}`;
		}
		else {
			line = candidate;
		}
	}
	if (line) lines.push(line);
	lines.push("╰─◇");
	return lines.join("\n");
}

// v2.9.66: ZK Zihad asked where "ZK BOT" is on top of the
// help file ("Help file er upore ZK BOT koi?") — the list
// now opens with a ZK BOT header carrying the thread
// prefix and the command total, so the old end total line
// is gone (no duplication).
function formatHelpHeader(prefix, total) {
	return [
		"╭─「 ZK BOT 」",
		`│ Prefix: ${prefix} • Commands: ${total}`,
		"╰─◇"
	].join("\n");
}

// Header first, then the category boxes joined with one
// blank line between them. When the whole list is too
// long for one Messenger message, boxes pack into as few
// messages as fit (a box is never split across messages);
// the header rides at the top of the first message.
function buildHelpMessages(categories, prefix = "_") {
	const catNames = Object.keys(categories).sort();
	let total = 0;
	const boxes = catNames.map(cat => {
		total += categories[cat].length;
		return formatCategoryBox(cat, categories[cat]);
	});
	const blocks = [formatHelpHeader(prefix, total), ...boxes];

	const messages = [];
	let current = "";
	for (const block of blocks) {
		const candidate = current ? `${current}\n\n${block}` : block;
		if (current && candidate.length > MAX_HELP_MESSAGE_CHARS) {
			messages.push(current);
			current = block;
		}
		else {
			current = candidate;
		}
	}
	messages.push(current);
	return messages;
}

// v3.4.2: with 334 commands the list no longer fits one
// message, and ZK Zihad does not want _help sending two
// messages (2026-12-22 10:17 +06). The list is two
// pages instead: _help sends page 1 only, _help2 sends
// page 2. Same design (ZK BOT header, one box per
// category); categories split contiguously in
// alphabetical order at the point closest to half the
// total box size, so both pages are even and each fits
// one message. A page footer points at the other page.
function buildHelpPages(categories, prefix = "_") {
	const catNames = Object.keys(categories).sort();
	let total = 0;
	const boxes = catNames.map(cat => {
		total += categories[cat].length;
		return formatCategoryBox(cat, categories[cat]);
	});
	const header = formatHelpHeader(prefix, total);

	if (boxes.length < 2)
		return [[header, ...boxes].join("\n\n")];

	// Split point (boxes[0..split) on page 1) minimizing
	// the size difference between the two pages; page
	// size counts the header, boxes, blank lines and the
	// footer, so the cap check below is the real length.
	const footer1 = `Page 1/2 — type ${prefix}help2`;
	const footer2 = `Page 2/2 — type ${prefix}help`;
	const pageLength = (pageBoxes, footer) =>
		[header, ...pageBoxes, footer].join("\n\n").length;

	let split = 1;
	let bestDiff = Infinity;
	for (let i = 1; i < boxes.length; i++) {
		const diff = Math.abs(
			pageLength(boxes.slice(0, i), footer1) -
			pageLength(boxes.slice(i), footer2)
		);
		if (diff < bestDiff) {
			bestDiff = diff;
			split = i;
		}
	}

	return [
		[header, ...boxes.slice(0, split), footer1].join("\n\n"),
		[header, ...boxes.slice(split), footer2].join("\n\n")
	];
}

const ROLE_LABELS = ["Everyone", "Group admin", "Bot admin"];

function roleLabel(role) {
	return ROLE_LABELS[role] || `Role ${role}`;
}

// _help <command> details: the old short layout — one
// line per field in the tree box — with ONE emoji before
// each field label (v2.9.56: v2.9.55 dumped the whole
// multi-line guide incl. Example links, which ZK Zihad
// rejected as too long; he asked for the old help info
// with only emojis added). v2.9.57 restores the Author
// and Version lines v2.9.55 dropped — ZK Zihad: "Author
// koi ... bolci na sob thik thakbe" (all old fields must
// stay). Usage shows the FIRST guide line only, and any
// guide line containing a link is dropped. Empty fields
// are omitted (Author/Version only when truly absent);
// aliases show "—" when the command has none. The full
// category-box list above stays emoji-free.
function formatCommandDetails(cfg, prefix) {
	const rawDescription = typeof cfg.description === "string"
		? cfg.description
		: (cfg.description?.en || "");
	const description = rawDescription.replace(/\s*\n\s*/g, " ").trim();

	// Guide shapes in the wild: "text", { en: "text" } and
	// { en: { body: "text", attachment: {...} } } (setname,
	// setleave, setwelcome, customrankcard) — the body shape
	// used to yield no Usage line at all.
	let guide = cfg.guide?.en ?? cfg.guide ?? "";
	if (guide && typeof guide === "object")
		guide = guide.body || guide.en?.body || guide.en || "";
	guide = String(guide).replace(/\{pn\}/g, `${prefix}${cfg.name}`);
	const usageLine = guide.split("\n")
		.map(line => line.trim())
		.filter(line => line && !/http/i.test(line))[0];

	const lines = [
		`╭─「 ${cfg.name} 」`,
		`│ 📌 Name: ${cfg.name}`
	];
	if (description)
		lines.push(`│ 📝 About: ${description}`);
	lines.push(`│ 🔤 Aliases: ${cfg.aliases?.length ? cfg.aliases.join(", ") : "—"}`);
	const author = String(cfg.author ?? "").trim();
	if (author)
		lines.push(`│ ✒️ Author: ${author}`);
	const version = String(cfg.version ?? "").trim();
	if (version)
		lines.push(`│ 🔢 Version: ${version}`);
	if (usageLine)
		lines.push(`│ ✍️ Usage: ${usageLine}`);
	lines.push(
		`│ 👤 Role: ${roleLabel(cfg.role)}`,
		`│ ⏱️ Cooldown: ${cfg.countDown || 1}s`,
		`╰─ Category: ${cfg.category || "other"}`
	);
	return lines.join("\n");
}

module.exports = {
	config: {
		name: "help",
		aliases: ["help2"],
		version: "3.0",
		author: "ZK Zihad",
		countDown: 5,
		role: 0,
		description: {
			en: "View command list and command usage"
		},
		category: "info",
		guide: {
			en: "{pn} [empty | <command name>]\n{pn}2 — command list page 2"
		},
		priority: 1
	},

	onStart: async function ({ message, args, event, threadsData, role }) {
		const { threadID } = event;
		const prefix = getPrefix(threadID);

		// ===== সব কমান্ডের লিস্ট =====
		// v2.9.40: the list shows EVERY command to everyone —
		// admins and members see the same full list. Role
		// checks still apply when a command is run; help only
		// lists and describes, it never grants permission.
		if (!args[0]) {
			const categories = {};

			for (const [name, cmd] of commands) {
				const cat = (cmd.config.category || "OTHER").toUpperCase();
				if (!categories[cat]) categories[cat] = [];
				categories[cat].push(name);
			}

			// v3.4.2: one page per call — _help is page 1,
			// _help2 (alias) is page 2; never two messages.
			// The handler normalizes commandName to "help",
			// so the typed word comes from the message body
			// (prefix stripped when present; bare help2 also
			// works in admin no-prefix mode).
			const typed = String(event.body || "").trim()
				.replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "")
				.split(/\s+/)[0]?.toLowerCase();
			const pages = buildHelpPages(categories, prefix);
			const page = typed === "help2" && pages[1] ? pages[1] : pages[0];
			return message.reply(page);
		}

		// ===== নির্দিষ্ট কমান্ডের ডিটেইলস =====
		const commandName = args[0].toLowerCase();
		const command = commands.get(commandName) || commands.get(aliases.get(commandName));

		if (!command)
			return message.reply(`❌ Command "${commandName}" not found.\nType ${prefix}help to see all commands.`);

		return message.reply(formatCommandDetails(command.config, prefix));
	},

	_test: { formatCategoryBox, formatHelpHeader, buildHelpMessages, buildHelpPages, formatCommandDetails, roleLabel, MAX_HELP_LINE_WIDTH, MAX_HELP_MESSAGE_CHARS }
};
