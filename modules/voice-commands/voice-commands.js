Module.register("voice-commands", {
	notificationReceived (notification) {
		if (notification === "DOM_OBJECTS_CREATED") {
			this.sendSocketNotification("GET_VOICE_STATUS");
		}
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "VOICE_COMMAND") {
			if (typeof payload === "string") this.sendNotification(payload);
			else if (payload?.action) this.sendNotification(payload.action, payload.value);
		} else if (notification === "VOICE_LISTENING") {
			this.sendNotification(notification, payload);
		}
	}
});
