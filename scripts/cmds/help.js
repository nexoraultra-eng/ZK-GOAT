const { getPrefix } = global.utils;
const { commands, aliases } = global.GoatBot;

const MAX_HELP_LINE_WIDTH = 34;

// Two commands per line, left column padded to the category's
// longest name + 2 spaces. If a pair would exceed the mobile
// width cap, the longer name moves left; if it still cannot
// fit, the pair falls back to two single lines.
function formatCategoryRows(names) {
	const list = [...names].sort();
	const longest = list.reduce((max, name) => Math.max(max, name.length), 0);
	const leftWidth = longest + 2;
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
		version: "2.1",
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
		if (!args[0]) {
			const categories = {};

			for (const [name, cmd] of commands) {
				if (cmd.config.role > role) continue; // যার পারমিশন নেই তার কাছে hide
				const cat = (cmd.config.category || "OTHER").toUpperCase();
				if (!categories[cat]) categories[cat] = [];
				categories[cat].push(name);
			}

			let total = 0;
			const catNames = Object.keys(categories).sort();
			const lines = ["╭─「 ZK Bot Help 」"];

			for (const cat of catNames) {
				const list = categories[cat].sort();
				total += list.length;
				lines.push(`├─ ${cat} ⬡`, ...formatCategoryRows(list));
			}
			lines.push(`╰─ Total: ${total} command${total === 1 ? "" : "s"}`);

			return message.reply(lines.join("\n"));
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

	_test: { formatCategoryRows, MAX_HELP_LINE_WIDTH }
};
