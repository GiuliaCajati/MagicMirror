Module.register("voice-commands", {
	getStyles () {
		return ["voice-commands.css"];
	},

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
			if (!payload) this.clearFeedback();
		} else if (notification === "VOICE_FEEDBACK") {
			this.showFeedback(payload);
		}
	},

	showFeedback ({ state, text }) {
		const labels = {
			listening: "Listening…",
			search: "Say your search",
			command: "Say a command",
			heard: "Heard"
		};
		const label = labels[state];
		if (!label) {
			this.clearFeedback();
			return;
		}
		if (!this.feedback) {
			this.feedback = document.createElement("div");
			this.feedback.className = "voice-feedback";
			this.feedback.setAttribute("role", "status");
			this.feedbackLabel = document.createElement("div");
			this.feedbackLabel.className = "voice-feedback-label";
			this.feedbackText = document.createElement("div");
			this.feedback.append(this.feedbackLabel, this.feedbackText);
			document.body.appendChild(this.feedback);
		}
		window.clearTimeout(this.feedbackTimer);
		this.feedback.setAttribute("aria-live", state === "listening" ? "off" : "polite");
		this.feedbackLabel.textContent = label;
		this.feedbackText.textContent = text;
		this.feedback.hidden = false;
		this.feedbackTimer = window.setTimeout(() => this.clearFeedback(), state === "heard" ? 5000 : 7500);
	},

	clearFeedback () {
		window.clearTimeout(this.feedbackTimer);
		if (this.feedback) {
			this.feedback.hidden = true;
			this.feedbackText.textContent = "";
		}
	}
});
