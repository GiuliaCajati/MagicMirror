const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { readdirSync } = require("node:fs");
const { homedir } = require("node:os");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { focusDictationFieldScript, replaceSearchFieldScript } = require("./browser-dictation.js");
const { controlVideo, visibleResults } = require("./youtube-controls.js");

const YOUTUBE_ORIGIN = "https://www.youtube.com";
const GOOGLE_ORIGINS = new Set(["https://www.google.com", "https://google.com", "https://consent.google.com"]);
const CHATGPT_ORIGIN = "https://chatgpt.com";
const DICTATION_STATUS_ORIGINS = new Set(["https://www.google.com", "https://google.com", CHATGPT_ORIGIN]);

function youtubePage (query) {
	const page = new URL(query ? "https://www.youtube.com/results" : "https://www.youtube.com/");
	if (query) page.searchParams.set("search_query", query);
	return page;
}

function googlePage (query) {
	const page = new URL(query ? "https://www.google.com/search" : "https://www.google.com/");
	if (query) page.searchParams.set("q", query);
	return page;
}

// This function runs in the managed Chromium tab, where YouTube can handle
// the form submission without reloading the entire document.
function submitYouTubeForm (query) {
	if (location.origin !== "https://www.youtube.com") return false;
	const fields = document.querySelectorAll('form[action="/results"] input[name="search_query"]');
	const field = Array.from(fields).find((input) => !input.disabled && input.getClientRects().length);
	if (!field?.form) return false;
	const form = field.form;
	field.value = query;
	field.dispatchEvent(new Event("input", { bubbles: true }));
	form.requestSubmit();
	return true;
}

function searchFieldValue (origin) {
	if (location.origin !== origin) return "";
	const selector = origin === "https://www.youtube.com" ? 'input[name="search_query"]' : 'textarea[name="q"], input[name="q"]';
	return Array.from(document.querySelectorAll(selector)).find((input) => !input.disabled && input.getClientRects().length)?.value.trim() ?? "";
}

function showBrowserVoiceStatus (state, origin, text) {
	if (location.origin !== origin || !document.body) return;
	const labels = {
		listening: "Listening…",
		search: "Say your search",
		command: "Say a command",
		type: "Ready to type",
		"type-unavailable": "Focus a text field",
		heard: "Heard",
		query: "Search",
		reply: "",
		followup: "",
		"assistant-listening": "Listening…",
		"assistant-thinking": "Thinking…",
		"assistant-error": "See the mirror",
		"assistant-reply": "Assistant answer on the mirror",
		"assistant-silent": "Assistant answer on the mirror"
	};
	let badge = document.getElementById("magicmirror-voice-status");
	if (badge) clearTimeout(badge.hideTimer);
	const label = labels[state];
	if (label === undefined || (!label && !text)) {
		badge?.remove();
		return;
	}
	if (!badge) {
		badge = document.createElement("div");
		badge.id = "magicmirror-voice-status";
		badge.setAttribute("role", "status");
		Object.assign(badge.style, {
			position: "fixed",
			top: "16px",
			left: "50%",
			transform: "translateX(-50%)",
			zIndex: "2147483647",
			pointerEvents: "none",
			background: "#161616",
			color: "#ffffff",
			border: "1px solid #666666",
			borderRadius: "8px",
			padding: "8px 14px",
			font: "600 16px system-ui"
		});
		document.body.appendChild(badge);
	}
	badge.textContent = [label, text].filter(Boolean).join(" · ");
	const duration = state === "heard" ? 5000 : state.startsWith("assistant-") ? 25_000 : 7500;
	badge.hideTimer = setTimeout(() => badge.remove(), duration);
}

function showBrowserTimer (endsAt) {
	if (!["https://www.youtube.com", "https://www.google.com", "https://google.com", "https://chatgpt.com"].includes(location.origin) || !document.body) return;
	let timer = document.getElementById("magicmirror-rest-timer");
	if (timer?.endsAt === endsAt) return;
	clearInterval(timer?.tick);
	timer?.remove();
	if (!endsAt) return;
	timer = document.createElement("div");
	timer.id = "magicmirror-rest-timer";
	timer.endsAt = endsAt;
	timer.setAttribute("role", "timer");
	Object.assign(timer.style, {
		position: "fixed", bottom: "16px", right: "16px", zIndex: "2147483647", pointerEvents: "none",
		padding: "8px 14px", background: "#161616", color: "white", borderRadius: "8px", font: "600 24px system-ui"
	});
	document.body.append(timer);
	const update = () => {
		const seconds = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
		timer.textContent = `Rest · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
		if (!seconds) {
			clearInterval(timer.tick);
			timer.remove();
		}
	};
	timer.tick = setInterval(update, 250);
	update();
}

function browserEnvironment (inherited) {
	const env = { ...inherited };
	env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
	if (!env.WAYLAND_DISPLAY && !env.DISPLAY) {
		try {
			const sockets = readdirSync(env.XDG_RUNTIME_DIR, { withFileTypes: true });
			env.WAYLAND_DISPLAY = sockets.find((entry) => entry.isSocket() && /^wayland-\d+$/.test(entry.name))?.name;
		} catch {
			// Chromium can report the display error if the desktop session is unavailable.
		}
	}
	return env;
}

class ChromiumSession {
	constructor (child, initialUrl) {
		this.child = child;
		this.initialUrl = initialUrl;
		this.input = child.stdio[3];
		this.output = child.stdio[4];
		this.pending = new Map();
		this.nextId = 0;
		this.buffer = "";
		this.exited = new Promise((resolveExit) => {
			child.once("close", () => {
				this.disconnect();
				resolveExit();
			});
		});
		this.input.on("error", () => this.disconnect());
		this.output.on("error", () => this.disconnect());
		this.output.on("end", () => this.disconnect());
		this.output.setEncoding("utf8");
		this.output.on("data", (chunk) => this.receive(chunk));
	}

	disconnect () {
		this.closed = true;
		for (const { reject, timeout } of this.pending.values()) {
			clearTimeout(timeout);
			reject(new Error("Chromium closed its control pipe"));
		}
		this.pending.clear();
	}

	receive (chunk) {
		// Chromium's private control pipe frames JSON messages with a NUL byte.
		const frames = (this.buffer + chunk).split("\0");
		this.buffer = frames.pop();
		for (const frame of frames) {
			if (!frame) continue;
			let reply;
			try {
				reply = JSON.parse(frame);
			} catch {
				this.disconnect();
				return;
			}
			const { id, result, error } = reply;
			const request = this.pending.get(id);
			if (!request) continue;
			this.pending.delete(id);
			clearTimeout(request.timeout);
			if (error) request.reject(new Error(error.message));
			else request.resolve(result);
		}
	}

	send (method, params, sessionId) {
		if (this.closed) return Promise.reject(new Error("Chromium is closed"));
		const id = ++this.nextId;
		return new Promise((resolveReply, reject) => {
			const timeout = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Chromium did not respond to ${method}`));
			}, 5000);
			this.pending.set(id, { resolve: resolveReply, reject, timeout });
			this.input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
		});
	}

	async getPage (url) {
		let target;
		// Chromium can accept commands before it has created its first tab.
		for (let attempt = 0; !target && attempt < 15; attempt++) {
			const { targetInfos } = await this.send("Target.getTargets");
			const pages = targetInfos.filter(({ type }) => type === "page");
			target = pages.find(({ targetId }) => targetId === this.targetId)
				?? pages.find((page) => page.url === url)
				?? pages[0];
			if (!target) await delay(200);
		}
		if (!target) throw new Error("Chromium did not open a browser tab");
		this.targetId = target.targetId;
		return target;
	}

	async show (url, useSearchForm) {
		return this.showPage(await this.getPage(url), url, useSearchForm);
	}

	async searchCurrent (query) {
		const youtubeResults = youtubePage(query).href;
		const target = await this.getPage(youtubeResults);
		const tabUrl = target.url && target.url !== "about:blank" ? target.url : this.initialUrl;
		const onGoogle = GOOGLE_ORIGINS.has(URL.parse(tabUrl)?.origin);
		return this.showPage(target, onGoogle ? googlePage(query).href : youtubeResults, !onGoogle);
	}

	async searchGoogleIfActive (query) {
		const { targetInfos } = await this.send("Target.getTargets");
		const target = targetInfos.find(({ targetId, type }) => type === "page" && targetId === this.targetId);
		if (!GOOGLE_ORIGINS.has(URL.parse(target?.url ?? "")?.origin)) return false;
		await this.showPage(target, googlePage(query).href);
		return true;
	}

	async typeText (text, stillActive) {
		if (!this.targetId || !stillActive()) return false;
		const { targetInfos } = await this.send("Target.getTargets");
		const target = targetInfos.find(({ targetId, type }) => type === "page" && targetId === this.targetId);
		const url = URL.parse(target?.url ?? "");
		if (!url || !["http:", "https:"].includes(url.protocol) || !stillActive()) return false;
		return this.withPageSession(target.targetId, async (sessionId) => {
			const { frameTree } = await this.send("Page.getFrameTree", {}, sessionId);
			const { frame } = frameTree;
			const frameUrl = URL.parse(frame.url + (frame.urlFragment ?? ""));
			if (frameUrl?.href !== url.href || !stillActive()) return false;
			const { executionContextId } = await this.send("Page.createIsolatedWorld", {
				frameId: frame.id,
				worldName: "MagicMirror dictation"
			}, sessionId);
			const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: target.targetId });
			if (targetInfo?.url !== target.url || !stillActive()) return false;
			const { result } = await this.send("Runtime.evaluate", {
				expression: GOOGLE_ORIGINS.has(url.origin) ? replaceSearchFieldScript : focusDictationFieldScript,
				contextId: executionContextId,
				returnByValue: true
			}, sessionId);
			if (result?.value !== true || !stillActive()) return false;
			await this.send("Input.insertText", { text }, sessionId);
			return true;
		});
	}

	async play () {
		const homePage = youtubePage().href;
		const target = await this.getPage(homePage);
		const current = URL.parse(target.url);
		if (current?.origin !== YOUTUBE_ORIGIN) return this.showPage(target, homePage);
		await this.send("Target.activateTarget", { targetId: target.targetId });
		if (current.pathname !== "/watch" && !current.pathname.startsWith("/shorts/")) return;
		await this.evaluate(target.targetId, controlVideo, ["play"], true);
	}

	async pageUrl () {
		if (!this.targetId) return null;
		const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: this.targetId });
		return URL.parse(targetInfo?.url ?? "");
	}

	evaluate (targetId, fn, args, userGesture = false) {
		const expression = `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;
		return this.withPageSession(targetId, async (sessionId) => {
			const { result } = await this.send("Runtime.evaluate", { expression, returnByValue: true, userGesture }, sessionId);
			return result?.value;
		});
	}

	async showPage (target, url, useSearchForm) {
		const { targetId } = target;
		await this.send("Target.activateTarget", { targetId });
		if (target.url === url) return;
		await this.withPageSession(targetId, async (sessionId) => {
			const query = useSearchForm && URL.parse(target.url)?.origin === YOUTUBE_ORIGIN
				&& new URL(url).searchParams.get("search_query");
			if (query && await this.submitSearch(query, sessionId).catch(() => false)) return;
			const { errorText } = await this.send("Page.navigate", { url }, sessionId);
			if (errorText) throw new Error(errorText);
		});
	}

	async withPageSession (targetId, callback) {
		const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
		try {
			return await callback(sessionId);
		} finally {
			if (!this.closed) await this.send("Target.detachFromTarget", { sessionId });
		}
	}

	async submitSearch (query, sessionId) {
		const { result } = await this.send("Runtime.evaluate", {
			expression: `(${submitYouTubeForm.toString()})(${JSON.stringify(query)})`,
			returnByValue: true
		}, sessionId);
		return result?.value === true;
	}

	async close () {
		// Browser.close lets Chromium write clean exit state. Bound the wait so the
		// mirror can still shut down if Chromium is unresponsive.
		this.send("Browser.close").catch(() => {});
		const exited = await Promise.race([this.exited.then(() => true), delay(1200, false, { ref: false })]);
		if (!exited) {
			this.child.kill("SIGTERM");
			await Promise.race([this.exited, delay(600, null, { ref: false })]);
		}
	}
}

class YouTubeBrowser {
	constructor ({ launch = spawn, home = homedir(), env = process.env } = {}) {
		this.launch = launch;
		this.home = home;
		this.env = env;
		this.navigation = Promise.resolve();
		this.closeGeneration = 0;
	}

	async start (url) {
		const env = browserEnvironment(this.env);
		const args = [
			`--user-data-dir=${resolve(this.home, ".config", "magicmirror-public-youtube")}`,
			"--password-store=basic",
			"--no-first-run",
			"--no-default-browser-check",
			"--hide-crash-restore-bubble",
			"--disable-background-mode",
			"--incognito",
			"--remote-debugging-pipe"
		];
		if (env.WAYLAND_DISPLAY) args.push("--ozone-platform=wayland");
		args.push(url);

		const run = async (executable) => {
			const child = this.launch(executable, args, { env, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
			const session = new ChromiumSession(child, url);
			await once(child, "spawn");
			return session;
		};
		try {
			return await run("chromium");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			return run("chromium-browser");
		}
	}

	open (query) {
		return this.openPage(youtubePage(query).href);
	}

	openGoogle (query) {
		return this.openPage(googlePage(query).href);
	}

	openChatGPT () {
		return this.openPage(`${CHATGPT_ORIGIN}/`);
	}

	async openPage (url) {
		const closeGeneration = this.closeGeneration;
		if (this.closing) await this.closing;
		if (closeGeneration !== this.closeGeneration) return;
		if (!this.current) {
			const launching = this.start(url);
			this.current = launching;
			const navigation = launching.then((session) => {
				if (this.current === launching) return session.getPage(url);
			});
			this.navigation = navigation.catch(() => {});
			try {
				await navigation;
			} catch (error) {
				if (this.current === launching) {
					await this.close();
					throw error;
				}
			}
			return;
		}

		const launching = this.current;
		const session = await launching;
		if (launching !== this.current) return;
		if (session.closed) {
			this.close();
			return this.openPage(url);
		}
		return this.navigate(launching, session, () => session.show(url));
	}

	async search (query) {
		const launching = this.current;
		if (!launching) return;
		const session = await launching;
		return this.navigate(launching, session, () => session.show(youtubePage(query).href, true));
	}

	searchCurrent (query) {
		return this.openOrUseCurrent(youtubePage(query).href, (session) => session.searchCurrent(query));
	}

	async searchGoogleIfActive (query) {
		const launching = this.current;
		if (!launching) return false;
		const session = await launching.catch(() => null);
		if (!session) return false;
		try {
			return (await this.navigate(launching, session, () => session.searchGoogleIfActive(query))) === true;
		} catch (error) {
			if (launching !== this.current || session.closed) return false;
			throw error;
		}
	}

	async typeText (text, signal) {
		const launching = this.current;
		if (!launching || typeof text !== "string" || !text.trim() || signal?.aborted) return false;
		const session = await launching.catch(() => null);
		if (!session) return false;
		const stillActive = () => launching === this.current && !session.closed && !signal?.aborted;
		const typed = await this.navigate(launching, session, () => session.typeText(text, stillActive)).catch(() => false);
		return typed === true;
	}

	async withCurrent (action) {
		const launching = this.current;
		if (!launching) return;
		return launching.then((session) => this.navigate(launching, session, () => action(session)));
	}

	async screen () {
		const url = await this.withCurrent((session) => session.pageUrl()).catch(() => null);
		if (url?.origin === "https://consent.youtube.com"
			|| (url?.origin === "https://consent.google.com" && URL.parse(url.searchParams.get("continue") ?? "")?.origin === YOUTUBE_ORIGIN)) return "youtube";
		if (GOOGLE_ORIGINS.has(url?.origin)) return "google";
		if (url?.origin === CHATGPT_ORIGIN) return "chatgpt";
		if (url?.origin !== YOUTUBE_ORIGIN) return null;
		if (url.pathname === "/results") return "youtube-results";
		if (url.pathname === "/watch" || url.pathname.startsWith("/shorts/")) return "youtube-video";
		return "youtube";
	}

	async submitSearchField () {
		return this.withCurrent(async (session) => {
			const url = await session.pageUrl();
			if (!url || (!GOOGLE_ORIGINS.has(url.origin) && url.origin !== YOUTUBE_ORIGIN)) return null;
			const query = await session.evaluate(session.targetId, searchFieldValue, [url.origin]);
			return query ? { query, google: GOOGLE_ORIGINS.has(url.origin) } : null;
		});
	}

	async results (action = "label", value, signal) {
		return this.withCurrent(async (session) => {
			if (signal?.aborted) return null;
			return session.evaluate(session.targetId, visibleResults, [action, value ?? null], action === "select");
		});
	}

	async waitForResults (query, signal) {
		const until = Date.now() + 5500;
		let results;
		do {
			results = await this.results("label", null, signal).catch(() => null);
			if (results?.query === query && results.count > 0) return results;
			await delay(250, undefined, { signal });
		} while (this.current && Date.now() < until);
		return results?.query === query ? results : null;
	}

	async controlYouTube (action, expectedId, signal) {
		return this.withCurrent(async (session) => {
			const until = Date.now() + 10_000;
			let previous;
			do {
				if (signal?.aborted || session.closed) return false;
				const state = await session.evaluate(session.targetId, controlVideo, [action, expectedId ?? null], action === "play").catch(() => null);
				if (action !== "play") return Boolean(state);
				// Confirm the requested video's clock advances outside an ad.
				if (state?.playing && previous?.playing && state.id === previous.id && state.time > previous.time) return true;
				previous = state;
				await delay(350, undefined, { signal });
			} while (Date.now() < until);
			return false;
		});
	}

	play () {
		return this.openOrUseCurrent(youtubePage().href, (session) => session.play());
	}

	async openOrUseCurrent (url, action) {
		const launching = this.current;
		if (!launching) return this.openPage(url);
		const session = await launching;
		if (launching !== this.current) return;
		if (session.closed) return this.openPage(url);
		return this.navigate(launching, session, () => action(session));
	}

	async showVoiceStatus (state, text = "") {
		const launching = this.current;
		if (!launching) return;
		const update = Symbol();
		this.voiceStatusUpdate = update;
		const session = await launching;
		if (launching !== this.current || session.closed || !session.targetId) return;
		const { targetInfo } = await session.send("Target.getTargetInfo", { targetId: session.targetId });
		const origin = URL.parse(targetInfo?.url ?? "")?.origin;
		const showDictationStatus = DICTATION_STATUS_ORIGINS.has(origin) && ["type", "type-unavailable", "query", "reply", "followup"].includes(state);
		if (!origin || (origin !== YOUTUBE_ORIGIN && !showDictationStatus && origin !== session.dictationBadgeOrigin)) return;
		if (this.voiceStatusUpdate !== update || launching !== this.current) return;
		await session.withPageSession(session.targetId, (sessionId) => {
			if (this.voiceStatusUpdate !== update || launching !== this.current) return;
			session.dictationBadgeOrigin = showDictationStatus ? origin : null;
			const visibleState = origin === YOUTUBE_ORIGIN || showDictationStatus ? state : "";
			return session.send("Runtime.evaluate", {
				expression: `(${showBrowserVoiceStatus.toString()})(${JSON.stringify(visibleState)}, ${JSON.stringify(origin)}, ${JSON.stringify(text)})`
			}, sessionId);
		});
	}

	setTimer (endsAt) {
		clearInterval(this.timerRefresh);
		this.timerEndsAt = endsAt;
		const update = async () => {
			const launching = this.current;
			if (!launching) return;
			const session = await launching;
			if (launching === this.current && this.timerEndsAt === endsAt && !session.closed && session.targetId) {
				await session.evaluate(session.targetId, showBrowserTimer, [endsAt]);
			}
		};
		const refresh = () => update().catch(() => {});
		refresh();
		// A new document can replace the countdown during navigation.
		if (endsAt) this.timerRefresh = setInterval(refresh, 2000).unref();
	}

	navigate (launching, session, show) {
		const navigation = this.navigation.then(() => {
			if (launching === this.current && !session.closed) return show();
		});
		this.navigation = navigation.catch(() => {});
		return navigation;
	}

	close () {
		this.closeGeneration++;
		if (this.closing) return this.closing;
		if (!this.current) return Promise.resolve();
		const launching = this.current;
		this.current = null;
		this.closing = launching.then((session) => session.close(), () => {}).finally(() => {
			this.closing = null;
		});
		return this.closing;
	}
}

module.exports = { publicYouTube: new YouTubeBrowser(), YouTubeBrowser, youtubePage };
