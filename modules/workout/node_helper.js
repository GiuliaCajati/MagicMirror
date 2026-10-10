const { execFile } = require("node:child_process");
const NodeHelper = require("node_helper");
const Log = require("logger");

const WORKOUT_URL = "https://www.youtube.com/watch?v=pNqrkGnkUWc";

module.exports = NodeHelper.create({
	socketNotificationReceived (notification) {
		if (notification !== "OPEN_WORKOUT") return;

		const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
		const args = process.platform === "win32" ? ["/c", "start", "", WORKOUT_URL] : [WORKOUT_URL];
		const options = process.platform === "linux"
			? { env: { ...process.env, PATH: `${process.env.PATH || ""}:/usr/bin:/bin` } }
			: undefined;

		execFile(command, args, options, (error) => {
			if (error && error.code === "ENOENT" && command === "xdg-open") {
				execFile("gio", ["open", WORKOUT_URL], (fallbackError) => {
					if (fallbackError) {
						Log.error(`Could not open workout URL with xdg-open or gio: ${fallbackError.message}`);
					}
				});
				return;
			}

			if (error) {
				Log.error(`Could not open workout URL with ${command}: ${error.message}`);
			}
		});
	}
});
