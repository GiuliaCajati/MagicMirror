const NodeHelper = require("node_helper");
const Log = require("logger");
const { publicYouTube } = require("./youtube-browser.js");

module.exports = NodeHelper.create({
	socketNotificationReceived (notification) {
		if (notification !== "OPEN_PUBLIC_YOUTUBE" || process.platform !== "linux") return;
		publicYouTube.open().catch((error) => Log.warn(`Could not open YouTube in Chromium: ${error.message}`));
	},

	stop () {
		return publicYouTube.close();
	}
});
