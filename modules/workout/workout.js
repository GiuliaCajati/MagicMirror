Module.register("workout", {
	overlay: null,
	escapeHandler: null,
	voiceListening: false,

	getDom () {
		const wrapper = document.createElement("div");
		wrapper.className = "workout";

		const button = document.createElement("button");
		button.className = "workout-button";
		button.type = "button";
		button.textContent = "💪 Start Workout";
		button.addEventListener("click", () => this.openOverlay());

		const smileButton = document.createElement("button");
		smileButton.className = "workout-button";
		smileButton.type = "button";
		smileButton.textContent = ":)";
		smileButton.addEventListener("click", () => this.openOverlay(this.config.smileUrl));

		wrapper.append(button, smileButton);
		if (this.voiceListening) {
			const hint = document.createElement("div");
			hint.className = "workout-hint dimmed";
			hint.textContent = "Say \"Start my workout\"";
			wrapper.appendChild(hint);
		}

		return wrapper;
	},

	getStyles () {
		return ["workout.css"];
	},

	openOverlay (url = this.config.url) {
		if (this.overlay?.isConnected) return;
		if (!url) {
			Log.error("Workout URL is missing from the workout module configuration");
			return;
		}
		this.sendNotification("WORKOUT_PANEL_OPEN");

		const overlay = document.createElement("div");
		overlay.className = "workout-overlay";
		overlay.setAttribute("role", "dialog");
		overlay.setAttribute("aria-modal", "false");
		overlay.setAttribute("aria-label", "Workout");

		const toolbar = document.createElement("div");
		toolbar.className = "workout-overlay-toolbar";

		const title = document.createElement("div");
		title.className = "workout-overlay-title";
		title.textContent = "Workout";

		const closeButton = document.createElement("button");
		closeButton.className = "workout-overlay-button";
		closeButton.type = "button";
		closeButton.textContent = "Close";
		closeButton.addEventListener("click", () => this.closeOverlay());
		toolbar.append(title, closeButton);

		const player = document.createElement("div");
		player.className = "workout-overlay-player";

		const iframe = document.createElement("iframe");
		iframe.src = this.getEmbedUrl(url);
		iframe.title = "Workout video";
		iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
		iframe.allowFullscreen = true;
		iframe.referrerPolicy = "strict-origin-when-cross-origin";
		player.appendChild(iframe);

		overlay.append(toolbar, player);
		document.body.appendChild(overlay);
		this.overlay = overlay;

		this.escapeHandler = (event) => {
			if (event.key === "Escape") this.closeOverlay();
		};
		window.addEventListener("keydown", this.escapeHandler);
		closeButton.focus();
	},

	getEmbedUrl (url) {
		const destination = new URL(url);
		const isYoutubeHost = destination.hostname === "youtube.com" || destination.hostname.endsWith(".youtube.com");
		const videoId = destination.hostname === "youtu.be"
			? destination.pathname.slice(1)
			: isYoutubeHost && destination.pathname === "/watch"
				? destination.searchParams.get("v")
				: null;

		if (!videoId) return url;

		const embedUrl = new URL(`https://www.youtube.com/embed/${encodeURIComponent(videoId)}`);
		embedUrl.searchParams.set("autoplay", "1");
		embedUrl.searchParams.set("controls", "1");
		return embedUrl.toString();
	},

	closeOverlay () {
		if (!this.overlay) return;

		if (document.fullscreenElement && this.overlay.contains(document.fullscreenElement)) {
			document.exitFullscreen().catch(() => {});
		}

		const iframe = this.overlay.querySelector("iframe");
		if (iframe) iframe.src = "about:blank";
		this.overlay.remove();
		this.overlay = null;
		window.removeEventListener("keydown", this.escapeHandler);
		this.escapeHandler = null;
	},

	notificationReceived (notification, payload) {
		if (notification === "START_WORKOUT") {
			this.openOverlay();
		} else if (notification === "STOP_WORKOUT" || notification === "CALENDAR_PANEL_OPEN") {
			this.closeOverlay();
		} else if (notification === "VOICE_LISTENING" && this.voiceListening !== payload) {
			this.voiceListening = payload;
			this.updateDom();
		}
	}
});
