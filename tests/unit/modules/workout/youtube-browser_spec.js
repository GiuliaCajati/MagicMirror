import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import WorkoutBrowser from "../../../../modules/workout/youtube-browser";

const { YouTubeBrowser } = WorkoutBrowser;
const home = "/home/Mirror User";
const homePage = "https://www.youtube.com/";
const resultsPage = "https://www.youtube.com/results?search_query=Pilates+%26+mobility+%232";
const googlePage = "https://www.google.com/";
const googleResults = "https://www.google.com/search?q=Pilates+%26+mobility+%232";
const chatGPTPage = "https://chatgpt.com/";
const query = "Pilates & mobility #2";
const env = { XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-1" };

/**
 * Simulate a Chromium process and its two private DevTools streams.
 * @param {string} url Initial browser URL.
 * @param {Array<object>} requests Captured DevTools commands.
 * @param {(expression: string) => boolean} evaluate Evaluate a request in the simulated tab.
 * @param {boolean} exitOnClose Emit exit when the browser gets a close request.
 * @returns {EventEmitter} The simulated child.
 */
function makeChromium (url, requests, evaluate = () => false, exitOnClose = true) {
	const child = new EventEmitter();
	const input = new PassThrough();
	const output = new PassThrough();
	child.stdio = [null, null, null, input, output];
	child.kill = vi.fn();
	const youtubeTab = { targetId: "youtube-tab", type: "page", url };
	const otherTab = { targetId: "other-tab", type: "page", url: "about:blank" };
	let listed = false;
	input.on("data", (chunk) => {
		const request = JSON.parse(String(chunk).slice(0, -1));
		requests.push(request);
		let result = {};
		let error;
		if (request.method === "Target.getTargets") {
			result = { targetInfos: listed ? [otherTab, youtubeTab] : [youtubeTab] };
			listed = true;
		}
		if (request.method === "Target.getTargetInfo") result = { targetInfo: youtubeTab };
		if (request.method === "Target.attachToTarget") result = { sessionId: "youtube-session" };
		if (request.method === "Page.getFrameTree") result = { frameTree: { frame: { id: "main-frame", url: youtubeTab.url } } };
		if (request.method === "Page.createIsolatedWorld") result = { executionContextId: 123 };
		if (request.method === "Runtime.evaluate") {
			try {
				result = { result: { value: evaluate(request.params.expression) } };
			} catch (exception) {
				error = { message: exception.message };
			}
		}
		if (request.method === "Page.navigate") youtubeTab.url = request.params.url;
		if (request.method === "Input.insertText") child.emit("insert-text", request.params.text);
		const reply = `${JSON.stringify({ id: request.id, result, error })}\0`;
		output.write(reply.slice(0, 4));
		output.write(reply.slice(4));
		if (exitOnClose && request.method === "Browser.close") child.emit("close", 0);
	});
	queueMicrotask(() => child.emit("spawn"));
	return child;
}

/**
 * Create a loaded document with measurable test fields for the isolated focus script.
 * @param {string} url Document URL.
 * @param {string} html Document markup.
 * @returns {Window} The browser globals for the evaluation.
 */
function makePage (url, html) {
	const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
	Object.defineProperty(window.document, "readyState", { value: "complete" });
	for (const field of window.document.querySelectorAll("input, textarea, [contenteditable]")) {
		field.getClientRects = () => [{ left: 10, right: 260, top: 10, bottom: 42 }];
	}
	return window;
}

describe("public mirror Chromium launcher", () => {
	it("awaits fullscreen requests on the owned YouTube video tab", async () => {
		const watchPage = "https://www.youtube.com/watch?v=video";
		const requests = [];
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(watchPage, requests, () => true), home, env
		});
		try {
			await browser.open();
			expect(await browser.setFullscreen(true)).toBe(true);
			expect(await browser.setFullscreen(false)).toBe(true);
			expect(requests).toContainEqual(expect.objectContaining({
				method: "Target.activateTarget", params: { targetId: "youtube-tab" }
			}));
			expect(requests.filter(({ method }) => method === "Runtime.evaluate").map(({ params, sessionId }) => ({
				awaitPromise: params.awaitPromise,
				userGesture: params.userGesture,
				sessionId
			}))).toEqual([
				{ awaitPromise: true, userGesture: true, sessionId: "youtube-session" },
				{ awaitPromise: true, userGesture: false, sessionId: "youtube-session" }
			]);
			await browser.openGoogle();
			expect(await browser.setFullscreen(true)).toBe(false);
			expect(requests.filter(({ method }) => method === "Runtime.evaluate")).toHaveLength(2);
		} finally {
			await browser.close();
		}
	});

	it("does not claim a skip when YouTube's visible button leaves the same ad playing", async () => {
		const watchPage = "https://www.youtube.com/watch?v=video";
		const requests = [];
		const window = makePage(watchPage, `
			<div id="movie_player" class="ad-showing">
				<video class="html5-main-video"></video>
				<button class="ytp-skip-ad-button">Skip</button>
			</div>
		`);
		const button = window.document.querySelector("button");
		const clicked = vi.spyOn(button, "click");
		button.getBoundingClientRect = () => ({ left: 20, right: 150, top: 30, bottom: 65 });
		window.document.elementFromPoint = () => button;
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(watchPage, requests, (expression) => window.eval(expression)), home, env
		});
		try {
			await browser.open();
			expect(await browser.skipAd()).toBe("unavailable");
			expect(clicked).toHaveBeenCalledOnce();
			expect(requests).toContainEqual(expect.objectContaining({ method: "Runtime.evaluate", params: expect.objectContaining({ userGesture: true }) }));
			expect(await browser.skipAd(AbortSignal.abort())).toBe("unavailable");
			expect(clicked).toHaveBeenCalledOnce();
		} finally {
			await browser.close();
			window.close();
		}
	});

	it("relabels visible results after scrolling and plays the new second video in the managed tab", async () => {
		const requests = [];
		const window = makePage(resultsPage, Array.from({ length: 4 }, (_, index) => `
			<ytd-video-renderer><a id="video-title" href="/watch?v=video${index}">Cycling title ${index}</a></ytd-video-renderer>
		`).join(""));
		const { document } = window;
		const links = [...document.querySelectorAll("a")];
		let scroll = 0;
		let time = 0;
		Object.defineProperty(window, "innerHeight", { value: 300 });
		window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
		window.scrollBy = ({ top }) => { scroll += top; };
		document.elementFromPoint = (_x, y) => links.find((link) => {
			const { top, bottom } = link.getBoundingClientRect();
			return top <= y && y < bottom;
		});
		const picked = vi.fn();
		for (const [index, link] of links.entries()) {
			link.getBoundingClientRect = () => ({ left: 10, right: 240, top: index * 150 + 25 - scroll, bottom: index * 150 + 95 - scroll });
			link.addEventListener("click", (event) => {
				event.preventDefault();
				picked(index);
				window.history.pushState({}, "", link.href);
				const video = document.createElement("video");
				video.className = "html5-main-video";
				Object.defineProperties(video, {
					paused: { value: false },
					readyState: { value: 4 },
					currentTime: { get: () => ++time }
				});
				document.body.append(video);
			});
		}
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(resultsPage, requests, (expression) => window.eval(expression)), home, env
		});
		try {
			await browser.open(query);
			const labels = () => Array.from(document.querySelectorAll("#magicmirror-youtube-numbers span"), (badge) => badge.textContent);
			expect(await browser.waitForResults(query)).toMatchObject({ count: 2, query });
			expect(labels()).toEqual(["1", "2"]);
			expect(await browser.results("scroll", 1)).toMatchObject({ count: 2 });
			expect(labels()).toEqual(["1", "2"]);
			const ambiguous = await browser.results("select", "cycling");
			expect(ambiguous.matches.map(({ title }) => title)).toEqual(["Cycling title 1", "Cycling title 2"]);
			expect(picked).not.toHaveBeenCalled();
			expect(await browser.results("select", 2)).toEqual({ id: "video2" });
			expect(picked).toHaveBeenCalledExactlyOnceWith(2);
			expect(await browser.controlYouTube("play", "video2")).toBe(true);
			expect(requests.filter(({ method }) => method === "Target.attachToTarget").every(({ params }) => params.targetId === "youtube-tab")).toBe(true);
		} finally {
			await browser.close();
			window.close();
		}
	});

	it.each([
		[undefined, homePage],
		[query, resultsPage]
	])("passes the dedicated profile, prompt switches and one literal URL for %j", async (spokenQuery, url) => {
		const launch = vi.fn(() => makeChromium(url, []));
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.open(spokenQuery);
		expect(launch).toHaveBeenCalledExactlyOnceWith("chromium", [
			"--user-data-dir=/home/Mirror User/.config/magicmirror-public-youtube",
			"--password-store=basic",
			"--no-first-run",
			"--no-default-browser-check",
			"--hide-crash-restore-bubble",
			"--disable-background-mode",
			"--incognito",
			"--remote-debugging-pipe",
			"--ozone-platform=wayland",
			url
		], {
			env,
			stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"]
		});
		await browser.close();
	});

	it("reuses the initial tab through concurrent launches, then closes Chromium cleanly", async () => {
		const requests = [];
		const child = makeChromium(homePage, requests);
		const launch = vi.fn().mockReturnValue(child);
		const browser = new YouTubeBrowser({ launch, home, env });
		await Promise.all([browser.open(), browser.open(query)]);
		await browser.open(query);
		expect(launch).toHaveBeenCalledTimes(1);
		const activated = requests.filter(({ method }) => method === "Target.activateTarget");
		expect(activated.map(({ params }) => params.targetId)).toEqual(["youtube-tab", "youtube-tab"]);
		const navigations = requests.filter(({ method }) => method === "Page.navigate");
		expect(navigations).toEqual([expect.objectContaining({ params: { url: resultsPage }, sessionId: "youtube-session" })]);
		expect(requests.map(({ method }) => method)).not.toContain("Runtime.evaluate");
		await Promise.all([browser.close(), browser.close()]);
		expect(requests.filter(({ method }) => method === "Browser.close")).toHaveLength(1);
		expect(child.kill).not.toHaveBeenCalled();
	});

	it("searches in the existing tab and skips searches while the window is closed", async () => {
		const requests = [];
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), requests));
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.search(query);
		expect(launch).not.toHaveBeenCalled();
		await Promise.all([browser.open(), browser.search(query)]);
		expect(launch).toHaveBeenCalledTimes(1);
		expect(requests).toContainEqual(expect.objectContaining({
			method: "Page.navigate",
			params: { url: resultsPage },
			sessionId: "youtube-session"
		}));
		await browser.close();
		await browser.search(query);
		expect(launch).toHaveBeenCalledTimes(1);
	});

	it.each([
		["google", googlePage],
		["google-search", googleResults],
		["chatgpt", chatGPTPage],
		["search", resultsPage],
		["play", homePage]
	])("starts a closed browser for %s with the encoded public URL", async (command, url) => {
		const launch = vi.fn(() => makeChromium(url, []));
		const browser = new YouTubeBrowser({ launch, home, env });
		const commands = {
			google: () => browser.openGoogle(),
			"google-search": () => browser.openGoogle(query),
			chatgpt: () => browser.openChatGPT(),
			search: () => browser.searchCurrent(query),
			play: () => browser.play()
		};
		await commands[command]();
		expect(launch).toHaveBeenCalledTimes(1);
		expect(launch.mock.calls[0][1].at(-1)).toBe(url);
		await browser.close();
	});

	it("reuses the managed tab for Google, ChatGPT and YouTube without injecting scripts on other sites", async () => {
		const requests = [];
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), requests));
		const browser = new YouTubeBrowser({ launch, home, env });
		await Promise.all([browser.openGoogle(), browser.searchCurrent(query)]);
		await browser.showVoiceStatus("search");
		await browser.openChatGPT();
		await browser.showVoiceStatus("search");
		await browser.searchCurrent(query);
		await browser.play();
		expect(launch).toHaveBeenCalledTimes(1);
		const navigations = requests.filter(({ method }) => method === "Page.navigate");
		expect(navigations.map(({ params }) => params.url)).toEqual([googleResults, chatGPTPage, resultsPage]);
		expect(requests.map(({ method }) => method)).not.toContain("Runtime.evaluate");
		await browser.close();
	});

	it("runs a Google-only search on the managed Google tab without launching or redirecting other tabs", async () => {
		const requests = [];
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), requests));
		const browser = new YouTubeBrowser({ launch, home, env });
		expect(await browser.searchGoogleIfActive(query)).toBe(false);
		expect(launch).not.toHaveBeenCalled();

		await browser.openGoogle();
		expect(await browser.searchGoogleIfActive(query)).toBe(true);
		await browser.openChatGPT();
		expect(await browser.searchGoogleIfActive(query)).toBe(false);
		await browser.open();
		expect(await browser.searchGoogleIfActive(query)).toBe(false);
		await browser.close();
		expect(await browser.searchGoogleIfActive(query)).toBe(false);

		expect(launch).toHaveBeenCalledTimes(1);
		const navigations = requests.filter(({ method }) => method === "Page.navigate");
		expect(navigations.map(({ params }) => params.url)).toEqual([googleResults, chatGPTPage, homePage]);
	});

	it("waits for Google’s editable search field, replaces the query, and searches what is visible", async () => {
		const requests = [];
		const window = makePage(googlePage, `
			<input name="q" value="stale query">
			<form action="/search"><textarea name="q" disabled></textarea></form>
		`);
		const fields = window.document.querySelectorAll("[name=\"q\"]");
		fields[0].getClientRects = () => [{ left: 10, right: 260, top: -150, bottom: -118 }];
		const searchField = fields[1];
		const evaluate = vi.fn((expression) => {
			const result = window.eval(expression);
			if (evaluate.mock.calls.length === 1) searchField.disabled = false;
			return result;
		});
		const child = makeChromium(googlePage, requests, evaluate);
		child.on("insert-text", (text) => {
			const field = window.document.activeElement;
			field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
		});
		const browser = new YouTubeBrowser({ launch: () => child, home, env });
		try {
			await browser.openGoogle();
			expect(await browser.typeText("YouTube workouts")).toBe(true);
			expect(evaluate).toHaveBeenCalledTimes(2);
			expect(await browser.typeText(query)).toBe(true);
			expect(searchField.value).toBe(query);
			expect(fields[0].value).toBe("stale query");
			expect(await browser.submitSearchField()).toEqual({ query, google: true });
			await browser.openGoogle(searchField.value);
			expect(requests.filter(({ method }) => method === "Page.navigate").map(({ params }) => params.url)).toEqual([googleResults]);
		} finally {
			await browser.close();
			window.close();
		}
	});

	it("scrolls only the owned Google tab and skips cancelled requests", async () => {
		const requests = [];
		const window = makePage(googleResults, "");
		window.scrollBy = vi.fn();
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), requests, (expression) => window.eval(expression)));
		const browser = new YouTubeBrowser({ launch, home, env });
		try {
			expect(await browser.scrollGoogle(1)).toBe(false);
			expect(launch).not.toHaveBeenCalled();
			await browser.openGoogle(query);
			expect(await browser.scrollGoogle(1)).toBe(true);
			expect(await browser.scrollGoogle(-1)).toBe(true);
			expect(await browser.scrollGoogle(1, AbortSignal.abort())).toBe(false);
			await browser.openChatGPT();
			expect(await browser.scrollGoogle(-1)).toBe(false);
			expect(window.scrollBy.mock.calls.map(([options]) => options.top)).toEqual([
				Math.round(window.innerHeight * 0.65),
				-Math.round(window.innerHeight * 0.65)
			]);
		} finally {
			await browser.close();
			window.close();
		}
	});

	it.each([
		["open", homePage, "<input name=\"search_query\">"],
		["openGoogle", googlePage, "<textarea name=\"q\"></textarea>"],
		["openChatGPT", chatGPTPage, "<div id=\"prompt-textarea\" tabindex=\"0\" contenteditable=\"true\"></div>"]
	])("types literal dictation into the primary field after %s without submitting", async (open, url, html) => {
		const requests = [];
		const window = makePage(url, html);
		const field = window.document.body.firstElementChild;
		if (field.hasAttribute("contenteditable")) Object.defineProperty(field, "isContentEditable", { value: true });
		const launch = vi.fn(() => makeChromium(url, requests, (expression) => window.eval(expression)));
		const browser = new YouTubeBrowser({ launch, home, env });
		const spoken = "A \"quoted\" title & <tag>";

		expect(await browser.typeText(spoken)).toBe(false);
		expect(launch).not.toHaveBeenCalled();
		await browser[open]();
		expect(await browser.typeText(spoken)).toBe(true);
		expect(window.document.activeElement).toBe(field);
		expect(requests).toContainEqual(expect.objectContaining({
			method: "Target.attachToTarget",
			params: { targetId: "youtube-tab", flatten: true }
		}));
		expect(requests).toContainEqual(expect.objectContaining({
			method: "Runtime.evaluate",
			params: expect.objectContaining({ contextId: 123 }),
			sessionId: "youtube-session"
		}));
		expect(requests.filter(({ method }) => method.startsWith("Input."))).toEqual([expect.objectContaining({ method: "Input.insertText", params: { text: spoken }, sessionId: "youtube-session" })]);
		expect(requests.map(({ method }) => method)).not.toContain("Page.navigate");
		await browser.close();
		expect(await browser.typeText(spoken)).toBe(false);
		expect(launch).toHaveBeenCalledTimes(1);
		window.close();
	});

	it("types only into a safe focused text field on another public site", async () => {
		const url = "https://example.org/";
		const requests = [];
		const window = makePage(url, `
			<textarea id="note"></textarea>
			<form><input id="account"><input type="password" id="password"></form>
			<input id="payment" autocomplete="cc-name">
			<input id="verify" autocomplete="one-time-code">
			<iframe id="frame"></iframe>
		`);
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(url, requests, (expression) => window.eval(expression)),
			home,
			env
		});
		await browser.open();
		expect(await browser.typeText(query)).toBe(false);
		for (const id of ["account", "password", "payment", "verify", "frame"]) {
			const field = window.document.getElementById(id);
			field.focus();
			expect(window.document.activeElement).toBe(field);
			expect(await browser.typeText(query)).toBe(false);
		}
		window.document.getElementById("note").focus();
		expect(await browser.typeText(query)).toBe(true);
		expect(requests.filter(({ method }) => method.startsWith("Input."))).toHaveLength(1);
		await browser.close();
		window.close();
	});

	it("skips insertion when dictation is cancelled while locating a field", async () => {
		const requests = [];
		const controller = new AbortController();
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(homePage, requests, () => {
				controller.abort();
				return true;
			}),
			home,
			env
		});
		await browser.open();
		expect(await browser.typeText(query, controller.signal)).toBe(false);
		expect(requests.map(({ method }) => method)).toContain("Runtime.evaluate");
		expect(requests.map(({ method }) => method)).not.toContain("Input.insertText");
		await browser.close();
	});

	it("returns false if navigation destroys the text field's execution context", async () => {
		const requests = [];
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(homePage, requests, () => {
				throw new Error("Cannot find context with specified id");
			}),
			home,
			env
		});
		await browser.open();
		expect(await browser.typeText(query)).toBe(false);
		expect(requests.map(({ method }) => method)).not.toContain("Input.insertText");
		await browser.close();
	});

	it.each([["openGoogle", googlePage], ["openChatGPT", chatGPTPage]])("shows typing status only while needed after %s", async (open, url) => {
		const requests = [];
		const window = makePage(url, "<main></main>");
		const browser = new YouTubeBrowser({
			launch: () => makeChromium(url, requests, (expression) => window.eval(expression)),
			home,
			env
		});
		const badge = () => window.document.getElementById("magicmirror-voice-status");
		await browser[open]();
		await browser.showVoiceStatus("command");
		expect(requests.map(({ method }) => method)).not.toContain("Runtime.evaluate");
		await browser.showVoiceStatus("type");
		expect(badge()?.textContent).toBe("Ready to type");
		await browser.showVoiceStatus("type-unavailable");
		expect(badge()?.textContent).toBe("Focus a text field");
		await browser.showVoiceStatus("heard");
		expect(badge()).toBeNull();
		await browser.close();
		window.close();
	});

	it("opens YouTube from Google for play and attempts to resume an existing watch page", async () => {
		const requests = [];
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), requests));
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.openGoogle();
		await browser.play();
		expect(launch).toHaveBeenCalledTimes(1);
		expect(requests).toContainEqual(expect.objectContaining({ method: "Page.navigate", params: { url: homePage } }));
		await browser.close();

		const watchPage = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
		const video = { paused: true, play: vi.fn().mockResolvedValue(undefined) };
		const evaluate = (expression) => runInNewContext(expression, {
			URL,
			location: new URL(watchPage),
			document: { querySelector: () => video }
		});
		const watchBrowser = new YouTubeBrowser({
			launch: () => makeChromium(watchPage, requests, evaluate),
			home,
			env
		});
		await watchBrowser.open();
		await watchBrowser.play();
		expect(video.play).toHaveBeenCalledExactlyOnceWith();
		expect(requests).toContainEqual(expect.objectContaining({
			method: "Runtime.evaluate",
			params: expect.objectContaining({ userGesture: true })
		}));
		await watchBrowser.close();
	});

	it("fills and submits the loaded YouTube search form without a page navigation", async () => {
		const requests = [];
		const form = { requestSubmit: vi.fn() };
		const field = { form, getClientRects: () => [{}], dispatchEvent: vi.fn() };
		const evaluate = (expression) => runInNewContext(expression, {
			location: { origin: "https://www.youtube.com" },
			document: { querySelectorAll: () => [field] },
			Event
		});
		const launch = vi.fn(() => makeChromium(homePage, requests, evaluate));
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.open();
		const quotedQuery = "beginner \"Pilates\" & mobility";
		await browser.search(quotedQuery);
		expect(field.value).toBe(quotedQuery);
		expect(field.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "input", bubbles: true }));
		expect(form.requestSubmit).toHaveBeenCalledTimes(1);
		expect(requests.map(({ method }) => method)).not.toContain("Page.navigate");
		await browser.close();
	});

	it("shows a transient listening status in the managed tab", async () => {
		const requests = [];
		const badge = { style: {}, setAttribute: vi.fn(), remove: vi.fn() };
		const setTimeout = vi.fn();
		const evaluate = (expression) => runInNewContext(expression, {
			location: { origin: "https://www.youtube.com" },
			document: {
				getElementById: () => null,
				createElement: () => badge,
				body: { appendChild: vi.fn() }
			},
			setTimeout
		});
		const browser = new YouTubeBrowser({ launch: () => makeChromium(homePage, requests, evaluate), home, env });
		await browser.open();
		await browser.showVoiceStatus("search");
		expect(badge.textContent).toBe("Say your search");
		expect(setTimeout).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 7500);
		setTimeout.mock.calls[0][0]();
		expect(badge.remove).toHaveBeenCalledTimes(1);
		await browser.close();
	});

	it("falls back to chromium-browser if the chromium executable is absent", async () => {
		const missing = new EventEmitter();
		missing.stdio = [null, null, null, new PassThrough(), new PassThrough()];
		const error = Object.assign(new Error("missing"), { code: "ENOENT" });
		const launch = vi.fn().mockReturnValueOnce(missing).mockImplementation(() => makeChromium(homePage, []));
		const browser = new YouTubeBrowser({ launch, home, env });
		const opened = browser.open();
		missing.emit("error", error);
		missing.emit("close", -2);
		await opened;
		expect(launch.mock.calls.map(([name]) => name)).toEqual(["chromium", "chromium-browser"]);
		expect(launch.mock.calls[0][1]).toEqual(launch.mock.calls[1][1]);
		await browser.close();
	});

	it("reopens the public window after the user closes Chromium", async () => {
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), []));
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.open();
		launch.mock.results[0].value.emit("close", 0);
		await browser.open(query);
		expect(launch).toHaveBeenCalledTimes(2);
		expect(launch.mock.calls[1][1].at(-1)).toBe(resultsPage);
		await browser.close();
	});

	it("cancels an open queued before a second close and allows a later reopen", async () => {
		const child = makeChromium(homePage, [], undefined, false);
		const launch = vi.fn((_name, args) => makeChromium(args.at(-1), [])).mockReturnValueOnce(child);
		const browser = new YouTubeBrowser({ launch, home, env });
		await browser.open();
		const closing = browser.close();
		const queuedOpen = browser.openGoogle();
		expect(browser.close()).toBe(closing);
		await Promise.resolve();
		child.emit("close", 0);
		await Promise.all([closing, queuedOpen]);
		expect(launch).toHaveBeenCalledTimes(1);

		await browser.openChatGPT();
		expect(launch).toHaveBeenCalledTimes(2);
		expect(launch.mock.calls[1][1].at(-1)).toBe(chatGPTPage);
		await browser.close();
	});

	it("sends the workout button request to the shared public YouTube browser", async () => {
		const helperPath = new URL("../../../../modules/workout/node_helper.js", import.meta.url);
		const module = {};
		const publicYouTube = { open: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
		const imports = {
			node_helper: { create: (definition) => definition },
			logger: { warn: vi.fn() },
			"./youtube-browser.js": { publicYouTube }
		};
		const load = new Function("require", "module", "process", readFileSync(helperPath, "utf8"));
		load((name) => imports[name], module, { platform: "linux" });
		module.exports.socketNotificationReceived("OPEN_PUBLIC_YOUTUBE", { url: "https://example.org/" });
		expect(publicYouTube.open).toHaveBeenCalledExactlyOnceWith();
		await module.exports.stop();
		expect(publicYouTube.close).toHaveBeenCalledTimes(1);
	});
});
