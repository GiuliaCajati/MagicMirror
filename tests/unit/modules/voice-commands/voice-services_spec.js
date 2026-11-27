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
		close: vi.fn().mockResolvedValue(undefined),
		search: vi.fn().mockResolvedValue(undefined),
		showVoiceStatus: vi.fn().mockResolvedValue(undefined)
	};
	const imports = {
		node_helper: { create: (definition) => definition },
		"../workout/youtube-browser.js": { publicYouTube },
		...dependencies
	};
	load((name) => imports[name] ?? realRequire(name), module, "/tmp", runtime);
	const helper = module.exports;
	helper.sendSocketNotification = vi.fn();
	helper.publicYouTube = publicYouTube;
	vi.stubEnv("MM_OLLAMA_URL", "http://dylan-pc.local:11434");
	vi.stubEnv("MM_OLLAMA_MODEL", "test-model");
	vi.stubEnv("MM_YOUTUBE_API_KEY", "");
	return helper;
}

describe("voice command services", () => {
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
		expect(helper.publicYouTube.search).toHaveBeenCalledExactlyOnceWith("beginner Pilates");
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

	it("routes a wake-addressed short search straight to the open tab even with an API key", async () => {
		const helper = setupHelper();
		vi.stubEnv("MM_YOUTUBE_API_KEY", "test-key");
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const query = "20-minute beginner Pilates & stretching";
		await helper.handleUtterance({ text: `search for ${query}` });
		expect(helper.publicYouTube.search).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: `search for ${query}` });
		expect(helper.publicYouTube.search).toHaveBeenCalledExactlyOnceWith(query);
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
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
		await helper.handleUtterance({ dictation: `search YouTube for ${query}` });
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
		await helper.handleUtterance({ dictation: `search YouTube for ${query}` });
		expect(helper.publicYouTube.open).toHaveBeenCalledWith(query);
	});
});
