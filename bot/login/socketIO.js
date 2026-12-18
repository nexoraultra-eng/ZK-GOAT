// This module will be called if enabled in the config (severUptime.socket.enable = true)
/**
 * @example for connect to socket.io
 * view file ./connectSocketIO.example.js
 *
 * ZK Bot v2.8.9: the socket uptime channel is OPTIONAL. When
 * channelName/verifyToken are not configured (the shipped
 * config leaves verifyToken empty), skip quietly with an info
 * line instead of logging a scary SOCKET IO error at every
 * boot. Also attach at most once per http server — login.js
 * and dashboard/app.js both call this module, and stacking two
 * socket.io Servers on one http server is wrong.
 */
const { Server } = require("socket.io");
const { log, getText } = global.utils;
const { config } = global.GoatBot;

const attachedServers = new WeakSet();

module.exports = async (server) => {
	const { channelName, verifyToken } = config.serverUptime.socket || {};

	if (!channelName || !verifyToken) {
		log.info("SOCKET IO", "Socket uptime channel disabled (set serverUptime.socket.channelName + verifyToken in config to enable). (ZK Bot)");
		return;
	}
	if (!server || typeof server.on !== "function") {
		log.warn("SOCKET IO", "Socket uptime channel skipped — no http server available. (ZK Bot)");
		return;
	}
	if (attachedServers.has(server))
		return; // already attached by login.js or dashboard/app.js
	attachedServers.add(server);

	let io;
	try {
		io = new Server(server);
		log.info("SOCKET IO", getText("socketIO", "connected"));
	}
	catch (err) {
		attachedServers.delete(server);
		return log.err("SOCKET IO", getText("socketIO", "error"), err);
	}

	io.on("connection", (socket) => {
		if (socket.handshake.query.verifyToken != verifyToken) {
			io.to(socket.id).emit(channelName, {
				status: "error",
				message: "Token is invalid"
			});
			socket.disconnect();
			return;
		}
		log.info("SOCKET IO", `New client connected to socket: ${socket.id}`);
		io.to(socket.id).emit(channelName, {
			status: "success",
			message: "Connected to server successfully"
		});
		socket.on("disconnect", () => {
			log.info("SOCKET IO", `Client disconnected from socket: ${socket.id}`);
		});
	});
};
