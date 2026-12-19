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

module.exports = {
	config: {
		name: "help",
		version: "2.4",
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

		const cfg = command.config;
		const roleText = ["0 (All users)", "1 (Group admins)", "2 (Bot admins)"][cfg.role] || cfg.role;

		const description = typeof cfg.description === "string"
			? cfg.description
			: (cfg.description?.en || "No description");

		let guide = cfg.guide?.en || cfg.guide || "No guide";
		if (typeof guide === "object") guide = guide.en || "No guide";
		guide = guide.replace(/\{pn\}/g, `${prefix}${cfg.name}`);

		const msg =
			`┌───── NAME ⬤\n` +
			`│ ${cfg.name}\n` +
			`├───── INFO ⬡\n` +
			`│ Description: ${description}\n` +
			`│ Version: ${cfg.version || "1.0"}\n` +
			`│ Role: ${roleText}\n` +
			`│ Cooldown: ${cfg.countDown || 1}s\n` +
			`│ Author: ${cfg.author || "Unknown"}\n` +
			`│ Aliases: ${cfg.aliases?.length ? cfg.aliases.join(", ") : "None"}\n` +
			`├───── USAGE ⬡\n` +
			`│ ${guide.split("\n").join("\n│ ")}\n` +
			`└──────────⬤`;

		return message.reply(msg);
	},

	_test: { formatCategoryRows, formatCategoryHeader, computeColumnWidth, MAX_HELP_LINE_WIDTH, HEADER_WIDTH }
};
