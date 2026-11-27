"use strict";

const { controlVideo, inspectYouTubeAd, isYouTubeVideoPlaying, scrollYouTubeSidebar, searchFieldValue, setVideoFullscreen, verifyYouTubePlayback, visibleResults, waitForYouTubeAdSkip, waitForYouTubeResults, youtubeScreen } = require("./youtube-controls.js");
const { youtubePage } = require("./youtube-browser.js");
const { focusDictationFieldScript } = require("./browser-dictation.js");

const YOUTUBE_ORIGIN = youtubePage().origin;
const NAVIGATION_ORIGINS = new Set([YOUTUBE_ORIGIN, "https://consent.youtube.com", "https://consent.google.com"]);
const VIDEO_CONTROLS = new Set(["play", "pause", "rewind", "advance", "volume-up", "volume-down", "volume-set", "mute", "unmute"]);
const DISPLAY_INPUT = new Set(["mouseDown", "mouseWheel", "touchStart", "gestureScrollUpdate"]);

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
			control: (action, value) => this.control(action, value)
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
		window.on("resize", () => {
			if (this.window === window && this.fullscreen) this.applyBounds();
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
		this.bottomRect = rect;
		if (!this.fullscreen) view.setBounds(bounds);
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
			const allowFullscreen = (contents, permission, details) => permission === "fullscreen"
				&& contents === this.view?.webContents && details?.isMainFrame === true
				&& youtubeScreen(URL.parse(details.requestingUrl ?? "")) === "youtube-video";
			this.session.setPermissionCheckHandler((contents, permission, _origin, details) => allowFullscreen(contents, permission, details));
			this.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowFullscreen(contents, permission, details)));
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
			if (this.view !== view || input.type !== "keyDown" || input.isAutoRepeat) return;
			this.reportDisplayActivity();
			if (input.key === "Escape") {
				event.preventDefault();
				if (this.fullscreen) this.setFullscreen(false).catch(() => {});
				else this.dismiss(view);
			}
		});
		contents.on("input-event", (_event, input) => {
			if (this.view === view && DISPLAY_INPUT.has(input.type)) this.reportDisplayActivity();
		});
		contents.on("before-mouse-event", (_event, input) => {
			if (this.view === view && input.type === "mouseMove" && Math.hypot(input.movementX, input.movementY) >= 6) this.reportDisplayActivity();
		});
		contents.on("enter-html-full-screen", () => this.setViewFullscreen(view, true));
		contents.on("leave-html-full-screen", () => this.setViewFullscreen(view, false));
		contents.on("did-start-navigation", (event) => {
			if (event.isMainFrame && !event.isSameDocument) this.setViewFullscreen(view, false);
		});
		contents.on("render-process-gone", () => this.dismiss(view));
		this.view = view;
		this.window.contentView.addChildView(view);
		const labelResults = () => {
			if (this.view === view && this.screen() === "youtube-results") this.results().catch(() => {});
		};
		contents.on("did-finish-load", labelResults);
		contents.on("did-navigate-in-page", labelResults);
		return view;
	}

	reportDisplayActivity () {
		if (!this.onDisplayActivity) return;
		const now = performance.now();
		if (now - (this.lastDisplayActivity ?? -Infinity) < 500) return;
		this.lastDisplayActivity = now;
		this.onDisplayActivity();
	}

	resize (rect) {
		if (!this.view) return;
		const bounds = this.paneBounds(rect);
		if (!bounds) return;
		this.bottomRect = rect;
		if (!this.fullscreen) this.view.setBounds(bounds);
	}

	applyBounds () {
		if (!this.view || !this.available) return;
		if (this.fullscreen) {
			const { width, height } = this.window.getContentBounds();
			this.view.setBounds({ x: 0, y: 0, width, height });
			return;
		}
		const bounds = this.paneBounds(this.bottomRect);
		if (bounds) this.view.setBounds(bounds);
	}

	setViewFullscreen (view, enabled) {
		if (this.view !== view || Boolean(this.fullscreen) === enabled) return;
		this.fullscreen = enabled;
		this.applyBounds();
	}

	control (action, value) {
		if (!this.view || !VIDEO_CONTROLS.has(action)) return;
		this.evaluate(this.view, controlVideo, [action, null, value ?? null], ["play", "volume-up", "volume-set", "unmute"].includes(action)).catch(() => {});
	}

	screen () {
		const contents = this.view?.webContents;
		if (!contents || contents.isDestroyed()) return null;
		return youtubeScreen(URL.parse(contents.getURL())) ?? "youtube";
	}

	async evaluate (view, fn, args, userGesture = false) {
		const contents = view?.webContents;
		if (!contents || this.view !== view || contents.isDestroyed() || contents.isLoadingMainFrame()
			|| URL.parse(contents.getURL())?.origin !== YOUTUBE_ORIGIN) return null;
		const script = `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;
		return contents.executeJavaScript(script, userGesture);
	}

	async isPlaying () {
		const view = this.view;
		const playing = await this.evaluate(view, isYouTubeVideoPlaying, []).catch(() => false);
		return view === this.view && playing === true;
	}

	async submitSearchField () {
		const query = await this.evaluate(this.view, searchFieldValue, [YOUTUBE_ORIGIN]);
		return query ? { query, google: false } : null;
	}

	async results (action = "label", value, signal) {
		if (signal?.aborted || this.screen() !== "youtube-results") return null;
		return this.evaluate(this.view, visibleResults, [action, value ?? null], action === "select");
	}

	waitForResults (query, signal) {
		return waitForYouTubeResults(() => this.results("label", null, signal), query, signal);
	}

	controlYouTube (action, expectedId, signal, value) {
		const view = this.view;
		return verifyYouTubePlayback(
			(requestedAction = action) => this.evaluate(view, controlVideo, [requestedAction, expectedId ?? null, value ?? null],
				["play", "volume-up", "volume-set", "unmute"].includes(requestedAction)),
			action, signal, () => Boolean(view && view === this.view)
		);
	}

	async setFullscreen (enabled, signal) {
		const view = this.view;
		if (signal?.aborted || this.screen() !== "youtube-video") return false;
		if (enabled) view.webContents.focus();
		const applied = await this.evaluate(view, setVideoFullscreen, [enabled], enabled).catch(() => false);
		if (this.view !== view || applied !== true) return false;
		this.setViewFullscreen(view, enabled);
		return !signal?.aborted;
	}

	skipAd (signal) {
		const view = this.view;
		return waitForYouTubeAdSkip(
			(videoId, click) => this.evaluate(view, inspectYouTubeAd, [videoId ?? null, click], click),
			signal, () => Boolean(view && view === this.view)
		);
	}

	async scrollSidebar (direction, signal) {
		if (signal?.aborted) return "unavailable";
		return await this.evaluate(this.view, scrollYouTubeSidebar, [direction]).catch(() => null) ?? "unavailable";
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
		this.fullscreen = false;
		this.bottomRect = null;
		if (this.available) this.window.contentView.removeChildView(view);
		if (!view.webContents.isDestroyed()) view.webContents.close();
	}
}

module.exports = { YouTubePanel, youtubePanel: new YouTubePanel() };
