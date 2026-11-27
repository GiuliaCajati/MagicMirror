"use strict";

const { youtubePage } = require("./youtube-browser.js");
const { focusDictationFieldScript } = require("./browser-dictation.js");

const YOUTUBE_ORIGIN = youtubePage().origin;
const NAVIGATION_ORIGINS = new Set([YOUTUBE_ORIGIN, "https://consent.youtube.com", "https://consent.google.com"]);
const VIDEO_CONTROLS = new Set(["play", "pause", "rewind", "advance", "volume-up", "volume-down"]);

// This runs inside the public YouTube view. YouTube can change pages without
// reloading, so check the current origin and path here as well as in Electron.
function controlVideo (action) {
	if (location.origin !== "https://www.youtube.com") return;
	if (location.pathname !== "/watch" && !location.pathname.startsWith("/shorts/")) return;
	const video = document.querySelector("video.html5-main-video");
	if (!video) return;
	switch (action) {
		case "play": return video.play();
		case "pause": return video.pause();
		case "rewind": video.currentTime = Math.max(0, video.currentTime - 30); break;
		case "advance": video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 30); break;
		case "volume-up": video.volume = Math.min(1, video.volume + 0.1); video.muted = false; break;
		case "volume-down": video.volume = Math.max(0, video.volume - 0.1); break;
	}
}

class YouTubePanel {
	attach (window, electron, mirrorUrl, onError) {
		this.window = window;
		this.electron = electron;
		this.onError = onError;
		const mirrorOrigin = new URL(mirrorUrl).origin;
		const contents = window.webContents;
		const handlers = {
			open: (request, bounds) => this.open(request, bounds),
			resize: (bounds) => this.resize(bounds),
			close: () => this.close(),
			control: (action) => this.control(action)
		};
		for (const [action, handler] of Object.entries(handlers)) {
			contents.ipc.on(`workout-youtube:${action}`, (event, ...args) => {
				if (this.window !== window || !event.senderFrame || event.senderFrame !== contents.mainFrame) return;
				if (URL.parse(event.senderFrame.url)?.origin !== mirrorOrigin) return;
				handler(...args);
			});
		}
		contents.on("did-start-navigation", (event) => {
			if (this.window === window && event.isMainFrame && !event.isSameDocument) this.close();
		});
		contents.on("render-process-gone", () => {
			if (this.window === window) this.close();
		});
		window.once("closed", () => {
			if (this.window !== window) return;
			this.close();
			this.window = null;
		});
	}

	get available () {
		return Boolean(this.window && !this.window.isDestroyed());
	}

	get opened () {
		return Boolean(this.view);
	}

	owns (contents) {
		return Boolean(this.session && contents?.session === this.session);
	}

	paneBounds (rect) {
		if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
		const size = this.window.getContentBounds();
		const zoom = this.window.webContents.getZoomFactor();
		const clamp = (value, max) => Math.min(max, Math.max(0, Math.round(value * zoom)));
		const x = clamp(rect.x, size.width);
		const y = clamp(rect.y, size.height);
		return {
			x,
			y,
			width: Math.max(0, clamp(rect.x + rect.width, size.width) - x),
			height: Math.max(0, clamp(rect.y + rect.height, size.height) - y)
		};
	}

	open (request, rect) {
		const action = request?.action;
		if (action !== "home" && action !== "search" && action !== "play") return;
		const bounds = this.paneBounds(rect);
		if (!bounds) return;
		const alreadyOpen = this.opened;
		const view = this.view ?? this.createView();
		view.setBounds(bounds);
		if (action === "play" && alreadyOpen) {
			this.control("play");
			return;
		}
		const query = action === "search" && typeof request.query === "string" ? request.query.trim() : "";
		const url = youtubePage(query).href;
		if (view.webContents.getURL() !== url || view.webContents.isLoadingMainFrame()) {
			view.webContents.loadURL(url).catch((error) => {
				if (this.view === view && error.code !== "ERR_ABORTED") this.onError(error);
			});
		}
	}

	createView () {
		const { WebContentsView, session } = this.electron;
		if (!this.session) {
			// A partition without a persist: prefix uses an in-memory browser session.
			this.session = session.fromPartition("magicmirror-public-youtube");
			this.session.setPermissionCheckHandler(() => false);
			this.session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
			this.session.on("will-download", (event) => event.preventDefault());
		}
		const view = new WebContentsView({
			webPreferences: {
				session: this.session,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				autoplayPolicy: "no-user-gesture-required",
				disableDialogs: true,
				disableHtmlFullscreenWindowResize: true
			}
		});
		view.setBackgroundColor("#000000");
		const contents = view.webContents;
		const restrictNavigation = (event) => {
			if (event.isMainFrame && !NAVIGATION_ORIGINS.has(URL.parse(event.url)?.origin)) event.preventDefault();
		};
		contents.on("will-navigate", restrictNavigation);
		contents.on("will-redirect", restrictNavigation);
		contents.setWindowOpenHandler(() => ({ action: "deny" }));
		contents.on("before-input-event", (event, input) => {
			if (input.type === "keyDown" && input.key === "Escape") {
				event.preventDefault();
				this.dismiss(view);
			}
		});
		contents.on("render-process-gone", () => this.dismiss(view));
		this.view = view;
		this.window.contentView.addChildView(view);
		return view;
	}

	resize (rect) {
		if (!this.view) return;
		const bounds = this.paneBounds(rect);
		if (bounds) this.view.setBounds(bounds);
	}

	control (action) {
		if (!this.view || !VIDEO_CONTROLS.has(action)) return;
		const { webContents } = this.view;
		if (URL.parse(webContents.getURL())?.origin !== YOUTUBE_ORIGIN) return;
		const script = `(${controlVideo.toString()})(${JSON.stringify(action)})`;
		webContents.executeJavaScript(script, action === "play").catch(() => {});
	}

	async typeText (text, signal) {
		const view = this.view;
		if (!view || signal?.aborted) return false;
		const { webContents } = view;
		const url = webContents.getURL();
		if (URL.parse(url)?.origin !== YOUTUBE_ORIGIN) return false;
		try {
			webContents.focus();
			const focused = await webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: focusDictationFieldScript }]);
			if (!focused || signal?.aborted || this.view !== view || webContents.isDestroyed() || webContents.getURL() !== url) return false;
			await webContents.insertText(text);
			return true;
		} catch {
			return false;
		}
	}

	dismiss (view) {
		if (this.view !== view) return;
		this.close();
		if (this.available) this.window.webContents.send("workout-youtube:closed");
	}

	close () {
		const view = this.view;
		if (!view) return;
		this.view = null;
		if (this.available) this.window.contentView.removeChildView(view);
		if (!view.webContents.isDestroyed()) view.webContents.close();
	}
}

module.exports = { YouTubePanel, youtubePanel: new YouTubePanel() };
