const { execFile } = require("node:child_process");
const NodeHelper = require("node_helper");
const Log = require("logger");

const WORKOUT_URL = "https://www.youtube.com/watch?v=pNqrkGnkUWc";

module.exports = NodeHelper.create({
	socketNotificationReceived (notification) {
		if (notification !== "OPEN_WORKOUT") return;

		execFile("xdg-open", [WORKOUT_URL], (error) => {
			if (error) {
				Log.error(`Could not open workout URL in the default browser: ${error.message}`);
			}
		});
	}
});
