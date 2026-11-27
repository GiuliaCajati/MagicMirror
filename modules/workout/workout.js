Module.register("workout", {
	overlay: null,
	escapeHandler: null,
	voiceListening: false,
	playback: null,
	youtubeAPI: null,
	searchResults: null,
	publicYouTube: null,

	start () {
		window.mmWorkoutYouTube?.onClose?.(() => {
			if (this.publicYouTube) this.closeOverlay(false);
		});
	},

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
			hint.textContent = "Say “Hey Magic, start my workout”";
			wrapper.appendChild(hint);
		}

		return wrapper;
	},

	getStyles () {
		return ["workout.css"];
	},

	openOverlay (url = this.config.url, replace = false, workout = true) {
		if (this.overlay?.isConnected && !replace && !this.searchResults && !this.publicYouTube) return;
		if (!url) {
			Log.error("Workout URL is missing from the workout module configuration");
			return;
		}
		const embedUrl = this.getEmbedUrl(url);
		const content = this.createOverlay(workout ? "Workout" : "YouTube");
		const iframe = document.createElement("iframe");
		iframe.src = embedUrl;
		iframe.title = workout ? "Workout video" : "YouTube video";
		iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
		iframe.allowFullscreen = true;
		iframe.referrerPolicy = "strict-origin-when-cross-origin";
		content.appendChild(iframe);
		this.reportDisplayState(workout, false);
		if (embedUrl.searchParams.get("enablejsapi") === "1" && embedUrl.pathname.startsWith("/embed/")
			&& ["www.youtube.com", "www.youtube-nocookie.com"].includes(embedUrl.hostname)) {
			this.connectPlayer(iframe, workout);
		}
	},

	openPublicYouTube (request) {
		const browser = window.mmWorkoutYouTube;
		if (!browser) return false;
		if (request.action === "play" && this.overlay?.isConnected && this.playback) {
			this.startVideo();
			return true;
		}
		if (!this.publicYouTube) {
			const content = this.createOverlay("YouTube", { showYouTubeButton: false });
			const resize = () => {
				if (this.publicYouTube?.content === content) browser.resize(this.getPlayerBounds(content));
			};
			const observer = window.ResizeObserver ? new window.ResizeObserver(resize) : null;
			this.publicYouTube = { content, resize, observer };
			observer?.observe(content);
			window.addEventListener("resize", resize);
		}
		browser.open(request, this.getPlayerBounds(this.publicYouTube.content));
		return true;
	},

	getPlayerBounds (content) {
		const { x, y, width, height } = content.getBoundingClientRect();
		return { x, y, width, height };
	},

	createOverlay (label, { showYouTubeButton = true } = {}) {
		this.closeOverlay();
		this.sendNotification("WORKOUT_PANEL_OPEN");

		const overlay = document.createElement("div");
		overlay.className = "workout-overlay";
		overlay.setAttribute("role", "dialog");
		overlay.setAttribute("aria-modal", "false");
		overlay.setAttribute("aria-label", label);

		const toolbar = document.createElement("div");
		toolbar.className = "workout-overlay-toolbar";

		const title = document.createElement("div");
		title.className = "workout-overlay-title";
		title.textContent = label;
		toolbar.appendChild(title);

		if (showYouTubeButton) {
			const youtubeButton = document.createElement("button");
			youtubeButton.className = "workout-overlay-button";
			youtubeButton.type = "button";
			youtubeButton.textContent = "Open YouTube";
			youtubeButton.addEventListener("click", () => {
				if (!this.openPublicYouTube({ action: "home" })) this.sendSocketNotification("OPEN_PUBLIC_YOUTUBE");
			});
			toolbar.appendChild(youtubeButton);
		}

		const closeButton = document.createElement("button");
		closeButton.className = "workout-overlay-button";
		closeButton.type = "button";
		closeButton.textContent = "Close";
		closeButton.addEventListener("click", () => this.closeOverlay());
		toolbar.appendChild(closeButton);

		const player = document.createElement("div");
		player.className = "workout-overlay-player";

		overlay.append(toolbar, player);
		document.body.appendChild(overlay);
		this.overlay = overlay;

		this.escapeHandler = (event) => {
			if (event.key === "Escape") this.closeOverlay();
		};
		window.addEventListener("keydown", this.escapeHandler);
		closeButton.focus();
		return player;
	},

	getEmbedUrl (url) {
		const destination = new URL(url);
		const host = destination.hostname;
		const shortUrl = host === "youtu.be";
		const privacyHost = host === "www.youtube-nocookie.com";
		if (!shortUrl && !privacyHost && host !== "youtube.com" && !host.endsWith(".youtube.com")) return destination;
		const embedded = destination.pathname.startsWith("/embed/");
		const list = destination.searchParams.get("list");
		let videoId;
		if (shortUrl) videoId = destination.pathname.split("/")[1];
		else if (destination.pathname === "/watch") videoId = destination.searchParams.get("v");
		else if (destination.pathname === "/playlist" && list) videoId = "videoseries";
		else if (embedded) videoId = destination.pathname.split("/")[2];
		if (!videoId) return destination;

		const embedUrl = new URL(`https://${privacyHost ? host : "www.youtube.com"}/embed/${encodeURIComponent(videoId)}`);
		if (embedded) embedUrl.search = destination.search;
		embedUrl.searchParams.set("autoplay", "1");
		embedUrl.searchParams.set("controls", "1");
		embedUrl.searchParams.set("enablejsapi", "1");
		embedUrl.searchParams.set("origin", window.location.origin);
		if (list) {
			embedUrl.searchParams.set("listType", "playlist");
			embedUrl.searchParams.set("list", list);
		}
		return embedUrl;
	},

	loadYouTubeAPI () {
		if (window.YT?.Player) return Promise.resolve(window.YT);
		this.youtubeAPI ??= new Promise((resolve, reject) => {
			const previousCallback = window.onYouTubeIframeAPIReady;
			const script = document.createElement("script");
			script.src = "https://www.youtube.com/iframe_api";
			script.async = true;
			const release = () => {
				window.clearTimeout(timeout);
				window.onYouTubeIframeAPIReady = previousCallback;
			};
			const fail = () => {
				release();
				script.remove();
				reject(new Error("YouTube player API could not load"));
			};
			const timeout = window.setTimeout(fail, 10_000);
			window.onYouTubeIframeAPIReady = () => {
				release();
				resolve(window.YT);
				previousCallback?.();
			};
			script.addEventListener("error", fail, { once: true });
			document.head.appendChild(script);
		}).catch((error) => {
			this.youtubeAPI = null;
			throw error;
		});
		return this.youtubeAPI;
	},

	connectPlayer (iframe, workout) {
		const playback = { player: null, ready: false, pending: [] };
		this.playback = playback;
		this.loadYouTubeAPI().then((api) => {
			if (this.playback !== playback) return;
			playback.player = new api.Player(iframe, {
				events: {
					onReady: ({ target }) => {
						if (this.playback !== playback) return;
						playback.ready = true;
						for (const control of playback.pending) control(target);
						playback.pending.length = 0;
					},
					onStateChange: ({ data }) => {
						if (this.playback !== playback) return;
						const playing = data === api.PlayerState.PLAYING;
						const activeWorkout = workout && (playing || (data !== api.PlayerState.ENDED && this.displayState?.workout));
						this.reportDisplayState(Boolean(activeWorkout), playing);
					}
				}
			});
		}).catch((error) => {
			if (this.playback !== playback) return;
			this.playback = null;
			Log.error(error.message);
		});
	},

	reportDisplayState (workout, playing) {
		if ((this.displayState?.workout ?? false) === workout && (this.displayState?.playing ?? false) === playing) return;
		this.displayState = { workout, playing };
		this.sendNotification("WORKOUT_DISPLAY_STATE", this.displayState);
	},

	controlPlayback (control, publicAction) {
		if (this.publicYouTube) {
			window.mmWorkoutYouTube.control(publicAction);
		} else if (this.playback?.ready) {
			control(this.playback.player);
		} else {
			this.playback?.pending.push(control);
		}
	},

	startVideo () {
		if (this.overlay?.isConnected && !this.searchResults) {
			this.controlPlayback((player) => player.playVideo(), "play");
		} else {
			this.openOverlay();
		}
	},

	changeVolume (action, payload) {
		const requestId = payload?.requestId;
		const value = payload?.value ?? payload;
		const report = (state) => {
			if (requestId) this.sendNotification("WORKOUT_VOLUME_REPORT", { requestId, ...state });
		};
		if (this.publicYouTube) {
			if (value === undefined) window.mmWorkoutYouTube.control(action);
			else window.mmWorkoutYouTube.control(action, value);
			report();
			return;
		}
		const playback = this.playback;
		if (!playback || (requestId && !playback.ready)) {
			report();
			return;
		}
		this.controlPlayback((player) => {
			const volume = player.getVolume();
			if (!Number.isFinite(volume)) return report();
			const muted = player.isMuted();
			if (action === "volume-status") return report({ volume, muted, changed: false });
			let targetVolume = volume;
			let targetMuted = muted;
			const step = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 10;
			switch (action) {
				case "volume-up": targetVolume += step; targetMuted = false; break;
				case "volume-down": targetVolume -= step; break;
				case "volume-set":
					if (!Number.isFinite(value)) return report();
					targetVolume = value;
					if (value > 0) targetMuted = false;
					break;
				case "mute": targetMuted = true; break;
				case "unmute": targetMuted = false; break;
			}
			targetVolume = Math.min(100, Math.max(0, Math.round(targetVolume)));
			if (targetVolume !== volume) player.setVolume(targetVolume);
			if (targetMuted !== muted) {
				if (targetMuted) player.mute();
				else player.unMute();
			}
			if (!requestId) return;
			const verify = (remaining) => {
				if (this.playback !== playback) return report();
				if (player.getVolume() === targetVolume && player.isMuted() === targetMuted) {
					return report({ volume: targetVolume, muted: targetMuted, changed: targetVolume !== volume || targetMuted !== muted });
				}
				if (!remaining) return report();
				window.setTimeout(() => verify(remaining - 1), 150);
			};
			verify(6);
		});
	},

	seekBy (seconds) {
		this.controlPlayback((player) => {
			const current = player.getCurrentTime();
			const duration = player.getDuration();
			if (!Number.isFinite(current)) return;
			const position = Math.max(0, current + seconds);
			player.seekTo(duration > 0 ? Math.min(duration, position) : position, true);
		}, seconds > 0 ? "advance" : "rewind");
	},

	playSavedWorkout (name) {
		const normalize = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
		const saved = {
			"default workout": this.config.url,
			smile: this.config.smileUrl,
			...this.config.savedWorkouts
		};
		const spokenName = normalize(name);
		const match = Object.entries(saved).find(([label]) => normalize(label) === spokenName);
		if (match?.[1]) this.openOverlay(match[1], true);
	},

	showSearchResults (results) {
		const content = this.createOverlay("YouTube results");
		this.searchResults = results;
		const list = document.createElement("ol");
		list.className = "workout-search-results";
		for (const [index, result] of results.entries()) {
			const item = document.createElement("li");
			const button = document.createElement("button");
			button.type = "button";
			button.className = "workout-overlay-button";
			button.textContent = result.title;
			button.addEventListener("click", () => this.playSearchResult(index + 1));
			item.appendChild(button);
			list.appendChild(item);
		}
		content.appendChild(list);
	},

	playSearchResult (number) {
		const result = this.searchResults?.[number - 1];
		if (result) this.openOverlay(`https://www.youtube.com/watch?v=${encodeURIComponent(result.id)}`, true, false);
	},

	closeOverlay (closePublicYouTube = true) {
		if (!this.overlay) return;
		if (this.publicYouTube) {
			const { observer, resize } = this.publicYouTube;
			this.publicYouTube = null;
			observer?.disconnect();
			window.removeEventListener("resize", resize);
			if (closePublicYouTube) window.mmWorkoutYouTube.close();
		}

		if (document.fullscreenElement && this.overlay.contains(document.fullscreenElement)) {
			document.exitFullscreen().catch(() => {});
		}

		const iframe = this.overlay.querySelector("iframe");
		const playback = this.playback;
		this.playback = null;
		playback?.player?.destroy();
		if (iframe) iframe.src = "about:blank";
		this.overlay.remove();
		this.overlay = null;
		this.reportDisplayState(false, false);
		this.sendNotification("WORKOUT_PANEL_CLOSED");
		this.searchResults = null;
		window.removeEventListener("keydown", this.escapeHandler);
		this.escapeHandler = null;
	},

	notificationReceived (notification, payload) {
		switch (notification) {
			case "START_WORKOUT": this.openOverlay(); break;
			case "START_VIDEO": this.startVideo(); break;
			case "STOP_WORKOUT":
			case "CALENDAR_PANEL_OPEN": this.closeOverlay(); break;
			case "PAUSE_WORKOUT": this.controlPlayback((player) => player.pauseVideo(), "pause"); break;
			case "RESUME_WORKOUT": this.controlPlayback((player) => player.playVideo(), "play"); break;
			case "WORKOUT_VOLUME_UP": this.changeVolume("volume-up", payload); break;
			case "WORKOUT_VOLUME_DOWN": this.changeVolume("volume-down", payload); break;
			case "WORKOUT_VOLUME_SET": this.changeVolume("volume-set", payload); break;
			case "WORKOUT_MUTE": this.changeVolume("mute", payload); break;
			case "WORKOUT_UNMUTE": this.changeVolume("unmute", payload); break;
			case "WORKOUT_VOLUME_STATUS": this.changeVolume("volume-status", payload); break;
			case "REWIND_WORKOUT": this.seekBy(-30); break;
			case "ADVANCE_WORKOUT": this.seekBy(30); break;
			case "PLAY_SAVED_WORKOUT": this.playSavedWorkout(payload); break;
			case "OPEN_YOUTUBE_PANEL": this.openPublicYouTube(payload); break;
			case "CLOSE_YOUTUBE_PANEL":
				if (this.publicYouTube) this.closeOverlay();
				break;
			case "YOUTUBE_RESULTS": this.showSearchResults(payload); break;
			case "PLAY_YOUTUBE_RESULT": this.playSearchResult(payload); break;
			case "CLOSE_YOUTUBE_RESULTS":
				if (this.searchResults) this.closeOverlay();
				break;
			case "VOICE_LISTENING":
				if (this.voiceListening !== payload) {
					this.voiceListening = payload;
					this.updateDom();
				}
				break;
		}
	}
});
