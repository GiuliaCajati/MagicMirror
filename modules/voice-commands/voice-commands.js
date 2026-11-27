Module.register("voice-commands", {
	getStyles () {
		return ["voice-commands.css"];
	},

	notificationReceived (notification, payload, sender) {
		if (notification === "DOM_OBJECTS_CREATED") {
			this.sendSocketNotification("GET_VOICE_STATUS");
		} else if (notification === "CALENDAR_EVENTS" && sender?.name === "calendar") {
			this.sendSocketNotification("VOICE_CALENDAR_DATA", payload);
		} else if (notification === "WORKOUT_VOLUME_REPORT" && sender?.name === "workout") {
			this.sendSocketNotification(notification, payload);
		} else if (notification === "WEATHER_UPDATED" && sender?.name === "weather") {
			const { type, tempUnits, updateInterval } = sender.config;
			this.sendSocketNotification("VOICE_WEATHER_DATA", {
				type, tempUnits, updateInterval,
				current: sender.currentWeatherObject?.simpleClone(),
				forecast: sender.getForecastArray()?.map((entry) => entry.simpleClone())
			});
		} else if (notification === "CALENDAR_PANEL_OPEN" || notification === "WORKOUT_PANEL_OPEN") {
			this.sendSocketNotification("VOICE_SCREEN", notification === "CALENDAR_PANEL_OPEN" ? "calendar" : "workout");
		} else if (notification === "CALENDAR_PANEL_CLOSED" || notification === "WORKOUT_PANEL_CLOSED") {
			this.sendSocketNotification("VOICE_SCREEN_CLOSED", notification === "CALENDAR_PANEL_CLOSED" ? "calendar" : "workout");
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
		} else if (notification === "VOICE_TIMER") {
			this.showTimer(payload);
		}
	},

	showTimer (endsAt) {
		window.clearInterval(this.timerInterval);
		this.timer?.remove();
		if (!endsAt) return;
		const timer = document.createElement("div");
		this.timer = timer;
		timer.className = "voice-timer";
		timer.setAttribute("role", "timer");
		document.body.append(timer);
		const tick = () => {
			const seconds = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
			timer.textContent = `Rest · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
		};
		tick();
		this.timerInterval = window.setInterval(tick, 250);
	},

	showFeedback ({ state, text }) {
		const labels = {
			listening: "Listening…",
			search: "Say your search",
			type: "Say what to type",
			"type-unavailable": "No text field available",
			command: "Say a command",
			heard: "Heard",
			query: "Search",
			reply: "Hey Magic",
			followup: "Hey Magic",
			ready: "Listening…",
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
		this.feedback.setAttribute("aria-live", state === "ready" || state.endsWith("listening") ? "off" : "polite");
		this.feedbackLabel.textContent = label;
		this.feedbackText.textContent = text;
		this.feedback.hidden = false;
		if (state === "ready") return;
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
