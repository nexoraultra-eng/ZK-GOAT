const { getPrefix } = global.utils;
const { commands, aliases } = global.GoatBot;

module.exports = {
	config: {
		name: "help",
		version: "2.0",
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

			// v2.8.9: build one block per category, then pack blocks
			// into messages of at most ~3500 chars so the list stays
			// sendable as the command count grows (200-300 target).
			const blocks = catNames.map((cat) => {
				const list = categories[cat].sort();
				total += list.length;
				return { cat, lines: list.map((name) => `│ ${name}\n`) };
			});
			const footer = `├─────────⬡\n│ » Currently, the bot has ${total} commands that can be used\n└──────────⬤`;
			const MAX_CHARS = 3500;
			const chunks = [];
			let current = "";
			for (const block of blocks) {
				const header = current === "" && chunks.length === 0
					? `┌───── ${block.cat} ⬤\n`
					: `├───── ${block.cat} ⬡\n`;
				const blockText = header + block.lines.join("");
				if (current && (current + blockText + footer).length > MAX_CHARS) {
					chunks.push(current + `└──────────⬤`);
					current = `┌───── ${block.cat} ⬤\n` + block.lines.join("");
				}
				else {
					current += blockText;
				}
			}
			chunks.push(current + footer);

			let last;
			for (const chunk of chunks)
				last = await message.reply(chunk);
			return last;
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
	}
};
