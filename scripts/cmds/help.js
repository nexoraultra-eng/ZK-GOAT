const { getPrefix } = global.utils;
const { commands, aliases } = global.GoatBot;

const MAX_HELP_LINE_WIDTH = 34;

// Category headers are dash-heavy, and Messenger renders
// box-drawing dashes wider than letters: a 34-char header
// wraps onto a second visual line, leaving what looks like
// a blank spacer line under every category. 28 chars keeps
// the whole header — dashes + label + dashes — on ONE
// continuous line in the chat bubble.
const HEADER_WIDTH = 28;

// One global column width for every category: the longest
// command name overall + 2 spaces, capped so a paired line
// ("│ " + column + right name) can stay inside the mobile
// width cap. Every category pads its left column to this
// same width, so the right column starts at the same
// position everywhere — no ragged, uneven columns.
function computeColumnWidth(allNames) {
	const longest = allNames.reduce((max, name) => Math.max(max, name.length), 0);
	return Math.min(longest + 2, MAX_HELP_LINE_WIDTH - 3);
}

// Category header centered on ONE continuous line: the
// "CATEGORY ⬡" label sits in the middle with dashes merged
// on both sides, no gaps, e.g. "├───────── INFO ⬡ ──────────".
function formatCategoryHeader(cat) {
	const label = ` ${cat} ⬡ `;
	const inner = HEADER_WIDTH - 1; // width after "├"
	if (label.length + 2 > inner)
		return `├─ ${cat} ⬡`.slice(0, HEADER_WIDTH);
	const dashes = inner - label.length;
	const left = Math.floor(dashes / 2);
	const right = dashes - left;
	return `├${"─".repeat(left)}${label}${"─".repeat(right)}`;
}

// Two commands per line, left column padded to the shared
// global column width. If a pair would exceed the mobile
// width cap, the longer name moves left; if it still cannot
// fit, the pair falls back to two single lines.
function formatCategoryRows(names, columnWidth = computeColumnWidth(names)) {
	const list = [...names].sort();
	const leftWidth = columnWidth;
	const rows = [];

	for (let i = 0; i < list.length; i += 2) {
		let left = list[i];
		let right = list[i + 1];
		if (!right) {
			rows.push(`│ ${left}`);
			continue;
		}

		let line = `│ ${left.padEnd(leftWidth)}${right}`;
		if (line.length > MAX_HELP_LINE_WIDTH && right.length > left.length) {
			[left, right] = [right, left];
			line = `│ ${left.padEnd(leftWidth)}${right}`;
		}
		if (line.length > MAX_HELP_LINE_WIDTH) {
			rows.push(`│ ${left}`, `│ ${right}`);
		}
		else {
			rows.push(line);
		}
	}
	return rows;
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
// two-column list above stays compact and emoji-free.
function formatCommandDetails(cfg, prefix) {
	const rawDescription = typeof cfg.description === "string"
		? cfg.description
		: (cfg.description?.en || "");
	const description = rawDescription.replace(/\s*\n\s*/g, " ").trim();

	let guide = cfg.guide?.en || cfg.guide || "";
	if (typeof guide === "object") guide = guide.en || "";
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
		version: "2.7",
		author: "ZK Zihad",
		countDown: 5,
		role: 0,
		description: {
			en: "View command list and command usage"
		},
		category: "info",
		guide: {
			en: "{pn} [empty | <command name>]"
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

			let total = 0;
			const catNames = Object.keys(categories).sort();
			const columnWidth = computeColumnWidth(catNames.flatMap(cat => categories[cat]));
			const lines = ["╭─「 ZK Bot Help 」"];

			for (const cat of catNames) {
				const list = categories[cat].sort();
				total += list.length;
				lines.push(formatCategoryHeader(cat), ...formatCategoryRows(list, columnWidth));
			}
			lines.push(`╰─ Total: ${total} command${total === 1 ? "" : "s"}`);

			// No blank/spacer lines anywhere: header, then its
			// command rows immediately, then the next header.
			return message.reply(lines.filter(line => line.trim().length > 0).join("\n"));
		}

		// ===== নির্দিষ্ট কমান্ডের ডিটেইলস =====
		const commandName = args[0].toLowerCase();
		const command = commands.get(commandName) || commands.get(aliases.get(commandName));

		if (!command)
			return message.reply(`❌ Command "${commandName}" not found.\nType ${prefix}help to see all commands.`);

		return message.reply(formatCommandDetails(command.config, prefix));
	},

	_test: { formatCategoryRows, formatCategoryHeader, computeColumnWidth, formatCommandDetails, roleLabel, MAX_HELP_LINE_WIDTH, HEADER_WIDTH }
};
