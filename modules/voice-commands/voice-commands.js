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
			type: "Say what to type",
			"type-unavailable": "No text field available",
			command: "Say a command",
			heard: "Heard",
			"assistant-listening": "Listening…",
			"assistant-thinking": "Thinking…",
			"assistant-error": "Phone a friend",
			"assistant-reply": "Assistant answer",
			"assistant-silent": "Assistant answer · audio unavailable"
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
		this.feedback.setAttribute("aria-live", state.endsWith("listening") ? "off" : "polite");
		this.feedbackLabel.textContent = label;
		this.feedbackText.textContent = text;
		this.feedback.hidden = false;
		const duration = state === "heard" ? 5000 : state.startsWith("assistant-") ? 25_000 : 7500;
		this.feedbackTimer = window.setTimeout(() => this.clearFeedback(), duration);
	},

	clearFeedback () {
		window.clearTimeout(this.feedbackTimer);
		if (this.feedback) {
			this.feedback.hidden = true;
			this.feedbackText.textContent = "";
		}
	}
});
