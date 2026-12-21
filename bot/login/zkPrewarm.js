"use strict";

/**
 * ZK Bot — boot prewarm (by ZK Zihad).
 *
 * v3.2.2: after commands load, warm the two slow first-use
 * paths in the BACKGROUND so the first real commands are
 * fast: (1) the GoatStore raw catalog fetch + parse, (2)
 * the uptime stats counts. Everything is fire-and-forget
 * with yields — prewarm must never delay or break boot.
 */

function prewarm(deps = {}) {
	const log = deps.log || null;
	const schedule = typeof deps.setImmediateFn === "function" ? deps.setImmediateFn : setImmediate;
	schedule(async () => {
		try {
			const store = deps.store || require("../../scripts/cmds/assets/zkGoatStore.js");
			if (store && typeof store.getIndex === "function") {
				await store.getIndex(deps.storeDeps || {});
				if (log && typeof log.info === "function")
					log.info("PREWARM", "[ZK Prewarm] GoatStore catalog warmed (ZK Bot)");
			}
		} catch (_) { /* prewarm is best-effort */ }
		try {
			const uptime = deps.uptime || require("../../scripts/cmds/uptime.js");
			if (uptime && uptime._test && typeof uptime._test.collectStats === "function") {
				await uptime._test.collectStats({});
				if (log && typeof log.info === "function")
					log.info("PREWARM", "[ZK Prewarm] uptime stats warmed (ZK Bot)");
			}
		} catch (_) { /* prewarm is best-effort */ }
	});
}

module.exports = { prewarm };
