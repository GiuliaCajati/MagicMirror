import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const helperPath = new URL("../../../../modules/voice-commands/node_helper.js", import.meta.url);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

/**
 * Load the voice helper with the MagicMirror-specific helper factory stubbed.
 * @param {object} runtime Process object used by the helper.
 * @param {object} dependencies Module overrides for the helper.
 * @returns {object} Voice helper with captured notifications and browser launches.
 */
function setupHelper (runtime = process, dependencies = {}) {
	const realRequire = createRequire(helperPath);
	const module = {};
	const load = new Function("require", "module", "__dirname", "process", readFileSync(helperPath, "utf8"));
	const publicYouTube = {
		open: vi.fn().mockResolvedValue(undefined),
		openGoogle: vi.fn().mockResolvedValue(undefined),
		openChatGPT: vi.fn().mockResolvedValue(undefined),
		close: vi.fn().mockResolvedValue(undefined),
		play: vi.fn().mockResolvedValue(undefined),
		searchCurrent: vi.fn().mockResolvedValue(undefined),
		searchGoogleIfActive: vi.fn().mockResolvedValue(false),
		typeText: vi.fn().mockResolvedValue(true),
		showVoiceStatus: vi.fn().mockResolvedValue(undefined)
	};
	const youtubePanel = { available: false, opened: false, typeText: vi.fn().mockResolvedValue(true) };
	const readAssistantSettings = vi.fn().mockReturnValue(null);
	const speakReply = vi.fn().mockResolvedValue(undefined);
	const imports = {
		node_helper: { create: (definition) => definition },
		"../workout/youtube-browser.js": { publicYouTube },
		"../workout/youtube-panel.js": { youtubePanel },
		"./assistant-settings.js": { readAssistantSettings },
		"./assistant-service.js": { ...realRequire("./assistant-service.js"), speakReply },
		...dependencies
	};
	load((name) => imports[name] ?? realRequire(name), module, "/tmp", runtime);
	const helper = module.exports;
	helper.sendSocketNotification = vi.fn();
	helper.publicYouTube = publicYouTube;
	helper.youtubePanel = youtubePanel;
	helper.readAssistantSettings = readAssistantSettings;
	helper.speakReply = speakReply;
	vi.stubEnv("MM_OLLAMA_URL", "http://dylan-pc.local:11434");
	vi.stubEnv("MM_OLLAMA_MODEL", "test-model");
	vi.stubEnv("MM_YOUTUBE_API_KEY", "");
	return helper;
}

/**
 * Attach a recognizer that acknowledges question and resume modes.
 * @param {object} helper Voice helper.
 * @returns {EventEmitter} The simulated recognizer.
 */
function attachRecognizer (helper) {
	const recognizer = new EventEmitter();
	recognizer.stdin = {
		writable: true,
		write: vi.fn((mode) => {
			if (mode !== "M") queueMicrotask(() => helper.handleRecognition({ mode }));
		})
	};
	helper.recognizer = recognizer;
	return recognizer;
}

describe("voice command services", () => {
	it("captures one question, calls local Ollama chat, and mutes the recognizer before speech", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		helper.readAssistantSettings.mockReturnValue({ enabled: true, url: "http://dylan-pc.local:11434", model: "gemma:latest" });
		const answer = "A short walk is a good place to start.";
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ message: { content: answer } }) });
		vi.stubGlobal("fetch", fetchMock);

		await helper.handleRecognition({ dictation: "phone a friend" });
		expect(recognizer.stdin.write).toHaveBeenCalledExactlyOnceWith("Q");
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "assistant-listening", text: "" });
		expect(fetchMock).not.toHaveBeenCalled();

		const question = "what is a good exercise to start with when I have been sitting all day";
		const reply = helper.handleRecognition({ assistantQuestion: question });
		await vi.waitFor(() => expect(recognizer.stdin.write).toHaveBeenLastCalledWith("M"));
		expect(helper.speakReply).not.toHaveBeenCalled();
		await helper.handleRecognition({ mode: "M" });
		await reply;

		const [url, options] = fetchMock.mock.calls[0];
		expect(url.href).toBe("http://dylan-pc.local:11434/api/chat");
		expect(options.method).toBe("POST");
		const payload = JSON.parse(options.body);
		expect(payload).toMatchObject({ model: "gemma:latest", stream: false });
		expect(payload.messages.map(({ role }) => role)).toEqual(["system", "user"]);
		expect(payload.messages[1]).toEqual({ role: "user", content: question });
		expect(helper.speakReply).toHaveBeenCalledExactlyOnceWith(answer, expect.any(AbortSignal));
		expect(recognizer.stdin.write.mock.calls).toEqual([["Q"], ["M"], ["R"]]);
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "assistant-reply", text: answer });
		expect(helper.assistantTurn).toBeNull();
	});

	it("shows a short offline message then handles local commands and browser searches", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		helper.readAssistantSettings.mockReturnValue({ enabled: true, url: "http://dylan-pc.local:11434", model: "gemma:latest" });
		vi.stubEnv("MM_YOUTUBE_API_KEY", "test-key");
		const fetchMock = vi.fn().mockRejectedValue(new TypeError("Connection refused"));
		vi.stubGlobal("fetch", fetchMock);
		await helper.handleRecognition({ dictation: "phone a friend" });
		await helper.handleRecognition({ assistantQuestion: "what is my next exercise" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "assistant-error",
			text: "Ollama didn’t respond. Is Dylan’s PC awake?"
		});
		expect(recognizer.stdin.write).toHaveBeenCalledExactlyOnceWith("Q");
		expect(helper.speakReply).not.toHaveBeenCalled();
		expect(helper.assistantTurn).toBeNull();

		await helper.handleRecognition({ text: "open calendar" });
		await helper.handleRecognition({ text: "start workout" });
		await helper.handleRecognition({ dictation: "pause my workout" });
		await helper.handleRecognition({ dictation: "open YouTube" });
		await helper.handleRecognition({ dictation: "search YouTube for beginner Pilates & stretching" });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "OPEN_CALENDAR");
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "START_WORKOUT");
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "PAUSE_WORKOUT");
		expect(helper.publicYouTube.open.mock.calls).toEqual([[undefined], ["beginner Pilates & stretching"]]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("keeps Ollama off when disabled even if the legacy environment is set", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		helper.readAssistantSettings.mockReturnValue({ enabled: false });
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await helper.handleUtterance({ dictation: "put my exercise video on hold" });
		await helper.handleUtterance({ dictation: "phone a friend" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "assistant-error",
			text: "Ollama is off. Run assistant setup to enable it."
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(recognizer.stdin.write).not.toHaveBeenCalled();
	});

	it("opens and searches YouTube in the desktop workout panel without Chromium or Ollama", async () => {
		const helper = setupHelper();
		helper.youtubePanel.available = true;
		const fetchMock = vi.fn().mockRejectedValue(new TypeError("Connection refused"));
		vi.stubGlobal("fetch", fetchMock);

		await helper.handleUtterance({ dictation: "play" });
		await helper.handleUtterance({ dictation: "open youtube" });
		await helper.handleUtterance({ dictation: "search youtube for 20-minute Pilates & stretching" });
		await helper.handleUtterance({ dictation: "close youtube" });

		const notifications = helper.sendSocketNotification.mock.calls.map(([, command]) => command);
		expect(notifications).toEqual([
			{ action: "OPEN_YOUTUBE_PANEL", value: { action: "play", query: undefined } },
			"CLOSE_YOUTUBE_RESULTS",
			{ action: "OPEN_YOUTUBE_PANEL", value: { action: "home", query: undefined } },
			"CLOSE_YOUTUBE_RESULTS",
			{ action: "OPEN_YOUTUBE_PANEL", value: { action: "search", query: "20-minute Pilates & stretching" } },
			"CLOSE_YOUTUBE_RESULTS",
			"CLOSE_YOUTUBE_PANEL"
		]);
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
		expect(helper.publicYouTube.play).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("routes a short search to the bottom YouTube pane unless the managed Google tab is active", async () => {
		const helper = setupHelper();
		helper.youtubePanel.available = true;
		helper.publicYouTube.searchGoogleIfActive.mockResolvedValueOnce(true);
		await helper.handleUtterance({ dictation: "search for New York pizza" });
		expect(helper.publicYouTube.searchGoogleIfActive).toHaveBeenCalledExactlyOnceWith("New York pizza");
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();

		helper.youtubePanel.opened = true;
		await helper.handleUtterance({ dictation: "search for chair yoga" });
		expect(helper.publicYouTube.searchGoogleIfActive).toHaveBeenCalledTimes(1);
		expect(helper.sendSocketNotification).toHaveBeenCalledExactlyOnceWith("VOICE_COMMAND", {
			action: "OPEN_YOUTUBE_PANEL",
			value: { action: "search", query: "chair yoga" }
		});
	});

	it("types literal text locally in the active managed browser or YouTube pane", async () => {
		const helper = setupHelper();
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const text = "C++ & Pilates — café!";

		await helper.handleRecognition({ dictation: `type ${text}` });
		expect(helper.publicYouTube.typeText).toHaveBeenCalledExactlyOnceWith(text, expect.any(AbortSignal));
		helper.youtubePanel.opened = true;
		helper.youtubePanel.available = true;
		await helper.handleRecognition({ dictation: "", awaiting: "type" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "type", text: "" });
		await helper.handleRecognition({ dictation: "close all open windows", typeContinuation: true });
		expect(helper.youtubePanel.typeText).toHaveBeenCalledExactlyOnceWith("close all open windows", expect.any(AbortSignal));
		expect(helper.publicYouTube.typeText).toHaveBeenCalledTimes(1);
		expect(helper.publicYouTube.close).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("shows guidance when the active pane has no text field", async () => {
		const helper = setupHelper();
		helper.youtubePanel.opened = true;
		helper.youtubePanel.typeText.mockResolvedValue(false);
		await helper.handleRecognition({ dictation: "type hello" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "type-unavailable",
			text: "Open a page or focus a text field, then try again."
		});
		expect(helper.publicYouTube.typeText).not.toHaveBeenCalled();
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
	});

	it("closes all mirror panels and the managed browser locally on a wake-addressed request", async () => {
		const helper = setupHelper();
		helper.youtubePanel.available = true;
		helper.youtubePanel.opened = true;
		const fetchMock = vi.fn().mockRejectedValue(new Error("Connection refused"));
		vi.stubGlobal("fetch", fetchMock);
		const text = "hey magic close all open windows";

		await helper.handleUtterance({ text });
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
		expect(helper.publicYouTube.close).not.toHaveBeenCalled();
		await helper.handleUtterance({ text, dictation: "close all open windows" });

		expect(helper.sendSocketNotification.mock.calls).toEqual([
			["VOICE_COMMAND", "STOP_WORKOUT"],
			["VOICE_COMMAND", "CLOSE_CALENDAR"]
		]);
		expect(helper.publicYouTube.close).toHaveBeenCalledExactlyOnceWith();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("restores the microphone and keeps the answer visible if local speech fails", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		helper.readAssistantSettings.mockReturnValue({ enabled: true, url: "http://dylan-pc.local:11434", model: "gemma:latest" });
		helper.speakReply.mockRejectedValueOnce(new Error("No audio output"));
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ message: { content: "Try a gentle stretch." } })
		}));
		await helper.handleRecognition({ dictation: "phone a friend" });
		const reply = helper.handleRecognition({ assistantQuestion: "what exercise should I try" });
		await vi.waitFor(() => expect(recognizer.stdin.write).toHaveBeenLastCalledWith("M"));
		await helper.handleRecognition({ mode: "M" });
		await reply;
		expect(recognizer.stdin.write.mock.calls).toEqual([["Q"], ["M"], ["R"]]);
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "assistant-silent",
			text: "Try a gentle stretch."
		});
		expect(helper.assistantTurn).toBeNull();
	});

	it("publishes wake-addressed feedback locally and sends only the indicator to YouTube", async () => {
		const helper = setupHelper();
		await helper.handleRecognition({ text: "talking in the background" });
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
		const runCommand = vi.spyOn(helper, "handleUtterance");
		await helper.handleRecognition({ preview: "" });
		await helper.handleRecognition({ preview: "search for" });
		expect(runCommand).not.toHaveBeenCalled();
		await helper.handleRecognition({ dictation: "", awaiting: "search" });
		await helper.handleRecognition({ preview: "beginner Pilates" });
		await helper.handleRecognition({ dictation: "beginner Pilates", searchContinuation: true });
		expect(helper.sendSocketNotification.mock.calls).toEqual([
			["VOICE_FEEDBACK", { state: "listening", text: "" }],
			["VOICE_FEEDBACK", { state: "listening", text: "search for" }],
			["VOICE_FEEDBACK", { state: "search", text: "" }],
			["VOICE_FEEDBACK", { state: "listening", text: "beginner Pilates" }],
			["VOICE_FEEDBACK", { state: "heard", text: "beginner Pilates" }]
		]);
		expect(helper.publicYouTube.showVoiceStatus.mock.calls).toEqual([["listening"], ["search"], ["listening"], ["heard"]]);
		expect(helper.publicYouTube.searchCurrent).toHaveBeenCalledExactlyOnceWith("beginner Pilates");
	});

	it("relaunches the Electron desktop once when restart is repeated", async () => {
		const app = { relaunch: vi.fn(), quit: vi.fn() };
		const runtime = { platform: "linux", versions: { electron: "42" }, env: {} };
		const helper = setupHelper(runtime, { electron: { app } });
		await helper.handleUtterance({ dictation: "restart the mirror" });
		await helper.handleUtterance({ dictation: "restart" });
		expect(app.relaunch).toHaveBeenCalledTimes(1);
		expect(app.relaunch).toHaveBeenCalledBefore(app.quit);
		expect(app.quit).toHaveBeenCalledTimes(1);
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
	});

	it("restarts only its own PM2 app and uses systemd for an explicit Pi reboot", async () => {
		const execFile = vi.fn();
		const runtime = { platform: "linux", versions: { electron: "42" }, env: { pm_id: "12" } };
		const helper = setupHelper(runtime, { "node:child_process": { execFile } });
		await helper.handleUtterance({ dictation: "restart" });
		expect(execFile).toHaveBeenCalledWith("pm2", ["restart", "12"], { timeout: 10_000 }, expect.any(Function));

		const rebootHelper = setupHelper(runtime, { "node:child_process": { execFile } });
		await rebootHelper.handleUtterance({ dictation: "reboot the pi" });
		expect(execFile).toHaveBeenLastCalledWith("systemctl", ["--no-ask-password", "reboot"], { timeout: 10_000 }, expect.any(Function));
	});

	it("keeps system actions out of Ollama and browser notifications", async () => {
		const helper = setupHelper();
		const systemCommand = vi.spyOn(helper, "runSystemCommand");
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ response: JSON.stringify({ action: "REBOOT_PI" }) })
		});
		vi.stubGlobal("fetch", fetchMock);
		helper.socketNotificationReceived("REBOOT_PI");
		await helper.handleUtterance({ text: "reboot the pi" });
		expect(fetchMock).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: "could you power cycle it" });
		const [, options] = fetchMock.mock.calls[0];
		expect(JSON.parse(options.body).system).not.toMatch(/REBOOT_PI|RESTART_MIRROR/);
		expect(systemCommand).not.toHaveBeenCalled();
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
	});

	it("runs local commands immediately while Ollama is unavailable", async () => {
		const helper = setupHelper();
		const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to connect"));
		vi.stubGlobal("fetch", fetchMock);
		await helper.handleUtterance({ text: "[unk]" });
		expect(fetchMock).not.toHaveBeenCalled();
		const fallback = helper.handleUtterance({ dictation: "put my exercise video on hold" });
		await helper.handleUtterance({ text: "open calendar" });
		await helper.handleUtterance({ dictation: "pause my workout" });
		await fallback;
		expect(helper.sendSocketNotification.mock.calls).toEqual([
			["VOICE_COMMAND", "OPEN_CALENDAR"],
			["VOICE_COMMAND", "PAUSE_WORKOUT"]
		]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];
		expect(url.href).toBe("http://dylan-pc.local:11434/api/generate");
		expect(JSON.parse(options.body)).toMatchObject({
			model: "test-model",
			prompt: "put my exercise video on hold",
			stream: false
		});
	});

	it("allows only supported Ollama actions and discards superseded requests", async () => {
		const helper = setupHelper();
		const respond = (result) => ({ ok: true, json: () => Promise.resolve({ response: JSON.stringify(result) }) });
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(respond({ action: "RUN_SHELL", value: "command" }))
			.mockResolvedValueOnce(respond({ action: "PLAY_YOUTUBE_RESULT", value: 8 }))
			.mockResolvedValueOnce(respond({ action: "RESUME_WORKOUT", url: "https://example.com/" }));
		vi.stubGlobal("fetch", fetchMock);
		await helper.handleUtterance({ dictation: "please do something else" });
		await helper.handleUtterance({ dictation: "play result eight" });
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: "start playing the exercise video again" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_COMMAND", "RESUME_WORKOUT");

		fetchMock.mockResolvedValueOnce(respond({ action: "RESUME_WORKOUT" }));
		const oldRequest = helper.handleUtterance({ dictation: "start playing the exercise video again" });
		await helper.handleUtterance({ dictation: "pause my workout" });
		await oldRequest;
		expect(helper.sendSocketNotification.mock.calls).toEqual([
			["VOICE_COMMAND", "RESUME_WORKOUT"],
			["VOICE_COMMAND", "PAUSE_WORKOUT"]
		]);
	});

	it("sends public home, search, and close commands to the shared workout browser", async () => {
		const helper = setupHelper();
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const query = "20-minute beginner Pilates & stretching";
		await helper.handleUtterance({ dictation: "open YouTube" });
		await helper.handleUtterance({ dictation: `search YouTube for ${query}` });
		await helper.handleUtterance({ dictation: "close YouTube" });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(helper.publicYouTube.open.mock.calls).toEqual([[undefined], [query]]);
		expect(helper.publicYouTube.close).toHaveBeenCalledTimes(1);
	});

	it("routes a wake-addressed short search to the browser context even with an API key", async () => {
		const helper = setupHelper();
		vi.stubEnv("MM_YOUTUBE_API_KEY", "test-key");
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const query = "20-minute beginner Pilates & stretching";
		await helper.handleUtterance({ text: `search for ${query}` });
		expect(helper.publicYouTube.searchCurrent).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: `search for ${query}` });
		expect(helper.publicYouTube.searchCurrent).toHaveBeenCalledExactlyOnceWith(query);
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("handles Google, ChatGPT, and general play phrases locally when Ollama is unavailable", async () => {
		const helper = setupHelper();
		const fetchMock = vi.fn().mockRejectedValue(new Error("Connection refused"));
		vi.stubGlobal("fetch", fetchMock);

		await helper.handleUtterance({ dictation: "open google" });
		await helper.handleUtterance({ dictation: "look up New York pizza & pasta" });
		await helper.handleUtterance({ dictation: "open chat g p t" });
		await helper.handleUtterance({ dictation: "play" });
		await helper.handleUtterance({ dictation: "play Ella Fitzgerald on YouTube" });
		await helper.handleUtterance({ dictation: "back to the mirror" });

		expect(helper.publicYouTube.openGoogle.mock.calls).toEqual([[], ["New York pizza & pasta"]]);
		expect(helper.publicYouTube.openChatGPT).toHaveBeenCalledTimes(1);
		expect(helper.publicYouTube.play).toHaveBeenCalledExactlyOnceWith();
		expect(helper.publicYouTube.open).toHaveBeenCalledExactlyOnceWith("Ella Fitzgerald");
		expect(helper.publicYouTube.close).toHaveBeenCalledTimes(1);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns up to three real video IDs with titles and opens the browser if search fails", async () => {
		const helper = setupHelper();
		vi.stubEnv("MM_YOUTUBE_API_KEY", "test-key");
		const items = [
			{ id: { channelId: "not a video" }, snippet: { title: "Channel" } },
			{ id: { videoId: "pNqrkGnkUWc" }, snippet: { title: "Pilates &amp; stretching" } },
			{ id: { videoId: "CJn5G_pxESg" }, snippet: { title: "Beginner Pilates" } },
			{ id: { videoId: "M7lc1UVf-VE" }, snippet: { title: "Another video" } },
			{ id: { videoId: "dQw4w9WgXcQ" }, snippet: { title: "Fourth video" } }
		];
		const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ items }) })
			.mockRejectedValueOnce(new TypeError("Failed to connect"));
		vi.stubGlobal("fetch", fetchMock);
		const query = "beginner Pilates";
		await helper.handleUtterance({ dictation: `show YouTube results for ${query}` });
		const [url] = fetchMock.mock.calls[0];
		expect(url.origin).toBe("https://www.googleapis.com");
		expect(url.pathname).toBe("/youtube/v3/search");
		expect(url.searchParams.get("q")).toBe(query);
		expect(url.searchParams.get("videoEmbeddable")).toBe("true");
		expect(url.searchParams.get("maxResults")).toBe("3");
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_COMMAND", {
			action: "YOUTUBE_RESULTS",
			value: [
				{ id: "pNqrkGnkUWc", title: "Pilates & stretching" },
				{ id: "CJn5G_pxESg", title: "Beginner Pilates" },
				{ id: "M7lc1UVf-VE", title: "Another video" }
			]
		});
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: `show YouTube results for ${query}` });
		expect(helper.publicYouTube.open).toHaveBeenCalledWith(query);
	});
});
