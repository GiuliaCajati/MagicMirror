import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import VoiceServices from "../../../../modules/voice-commands/voice-services";

const { youtubePage } = VoiceServices;
const helperPath = new URL("../../../../modules/voice-commands/node_helper.js", import.meta.url);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

/**
 * Load the voice helper with the MagicMirror-specific helper factory stubbed.
 * @returns {object} Voice helper with captured notifications and browser launches.
 */
function setupHelper () {
	const realRequire = createRequire(helperPath);
	const module = {};
	const load = new Function("require", "module", "__dirname", readFileSync(helperPath, "utf8"));
	load((name) => (name === "node_helper" ? { create: (definition) => definition } : realRequire(name)), module, "/tmp");
	const helper = module.exports;
	helper.sendSocketNotification = vi.fn();
	helper.openYouTubePage = vi.fn();
	vi.stubEnv("MM_OLLAMA_URL", "http://dylan-pc.local:11434");
	vi.stubEnv("MM_OLLAMA_MODEL", "test-model");
	vi.stubEnv("MM_YOUTUBE_API_KEY", "");
	return helper;
}

describe("voice command services", () => {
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

	it("opens the real YouTube home or results URL without an API key", async () => {
		const helper = setupHelper();
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const query = "20-minute beginner Pilates & stretching";
		await helper.handleUtterance({ dictation: "open YouTube" });
		await helper.handleUtterance({ dictation: `search YouTube for ${query}` });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(helper.openYouTubePage.mock.calls).toEqual([[undefined], [query]]);
		expect(youtubePage().href).toBe("https://www.youtube.com/");
		expect(youtubePage(query).origin).toBe("https://www.youtube.com");
		expect(youtubePage(query).pathname).toBe("/results");
		expect(youtubePage(query).searchParams.get("search_query")).toBe(query);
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
		expect(helper.openYouTubePage).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: `search YouTube for ${query}` });
		expect(helper.openYouTubePage).toHaveBeenCalledWith(query);
	});
});
