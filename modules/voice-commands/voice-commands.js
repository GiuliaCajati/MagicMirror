Module.register("voice-commands", {
	start () {
		this.displayInhibitors = new Map();
		for (const type of ["keydown", "pointerdown", "pointermove", "wheel"]) {
			window.addEventListener(type, (event) => this.reportDisplayActivity(event), { capture: true, passive: true });
		}
		for (const type of ["playing", "pause", "ended", "waiting", "emptied", "error"]) {
			document.addEventListener(type, (event) => {
				if (event.target.localName === "video") this.checkDisplayVideo();
			}, true);
		}
		new MutationObserver(() => {
			if (this.nativeVideoPlaying) this.checkDisplayVideo();
		}).observe(document.documentElement, { childList: true, subtree: true });
		window.addEventListener("pagehide", () => {
			this.workoutTimer?.stop();
			this.setDisplayInhibitor("workout", false);
			this.setDisplayInhibitor("mirror-video", false);
		});
	},

	reportDisplayActivity (event) {
		if (!event.isTrusted || event.repeat) return;
		if (event.type === "pointermove") {
			const point = { x: event.clientX, y: event.clientY };
			const previous = this.displayPointer;
			this.displayPointer ??= point;
			if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) < 6) return;
			this.displayPointer = point;
		}
		const now = performance.now();
		if (now - (this.lastDisplayActivity ?? -Infinity) < 500) return;
		this.lastDisplayActivity = now;
		this.sendSocketNotification("DISPLAY_ACTIVITY");
	},

	setDisplayInhibitor (name, active) {
		if (this.displayInhibitors.get(name) === active) return;
		this.displayInhibitors.set(name, active);
		this.sendSocketNotification("DISPLAY_INHIBITOR", { name, active });
	},

	checkDisplayVideo () {
		this.nativeVideoPlaying = [...document.querySelectorAll("video")].some((video) => !video.paused && !video.ended && video.readyState >= 2);
		this.setDisplayInhibitor("mirror-video", this.nativeVideoPlaying || this.workoutVideoPlaying === true);
	},

	getStyles () {
		return ["voice-commands.css"];
	},

	getScripts () {
		return ["workout-timer.js"];
	},

	notificationReceived (notification, payload, sender) {
		if (notification === "DOM_OBJECTS_CREATED") {
			this.sendSocketNotification("GET_VOICE_STATUS");
			this.setDisplayInhibitor("workout", this.displayInhibitors.get("workout") ?? false);
			this.checkDisplayVideo();
		} else if (notification === "HOME_PROFILE_CHANGED" && sender?.name === "home-profiles") {
			this.setWorkoutTimerProfile(payload);
		} else if (notification === "CALENDAR_EVENTS" && sender?.name === "calendar") {
			this.sendSocketNotification("VOICE_CALENDAR_DATA", payload);
		} else if (notification === "WORKOUT_VOLUME_REPORT" && sender?.name === "workout") {
			this.sendSocketNotification(notification, payload);
		} else if (notification === "WORKOUT_DISPLAY_STATE" && sender?.name === "workout") {
			this.workoutVideoPlaying = payload?.playing === true;
			this.setDisplayInhibitor("workout", payload?.workout === true);
			this.checkDisplayVideo();
		} else if (notification === "WEATHER_UPDATED" && sender?.name === "weather") {
			const { type, tempUnits, updateInterval } = sender.config;
			this.sendSocketNotification("VOICE_WEATHER_DATA", {
				type,
				tempUnits,
				updateInterval,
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
			const action = payload?.action ?? payload;
			if (action === "START_WORKOUT_TIMER") this.workoutTimer?.start();
			else if (action === "STOP_WORKOUT_TIMER") this.workoutTimer?.stop();
			else if (typeof payload === "string") this.sendNotification(payload);
			else if (payload?.action) this.sendNotification(payload.action, payload.value);
		} else if (notification === "VOICE_LISTENING") {
			this.voiceListening = payload === true;
			this.sendNotification(notification, payload);
			if (!payload) this.clearFeedback();
		} else if (notification === "VOICE_FEEDBACK") {
			this.showFeedback(payload);
		} else if (notification === "VOICE_TIMER") {
			this.showTimer(payload);
		}
	},

	setWorkoutTimerProfile (profile) {
		if (profile === "giulia") {
			this.workoutTimer ??= new window.WorkoutTimer({
				onActive: (active) => this.setDisplayInhibitor("workout-timer", active),
				playRemoteChime: () => {
					if (!this.voiceListening) return false;
					this.sendSocketNotification("WORKOUT_TIMER_CHIME");
					return true;
				}
			});
		} else {
			this.workoutTimer?.close();
			this.workoutTimer = null;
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
			timer.textContent = `Rest · ${window.WorkoutTimer.formatTime(endsAt - Date.now())}`;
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
