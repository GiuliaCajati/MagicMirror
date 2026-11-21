Module.register("voice-commands", {
	notificationReceived (notification) {
		if (notification === "DOM_OBJECTS_CREATED") {
			this.sendSocketNotification("GET_VOICE_STATUS");
		}
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "VOICE_COMMAND") {
			this.sendNotification(payload);
		} else if (notification === "VOICE_LISTENING") {
			this.sendNotification(notification, payload);
		}
	}
});
