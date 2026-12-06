import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import CalendarVoice from "../../../../modules/calendar-panel/calendar-voice";
import Display from "../../../../modules/voice-commands/display-idle";
import MirrorAnswers from "../../../../modules/voice-commands/mirror-answers";

const helperPath = new URL("../../../../modules/voice-commands/node_helper.js", import.meta.url);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.useRealTimers();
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
	let screen;
	const publicYouTube = {
		open: vi.fn((query) => { screen = query ? "youtube-results" : "youtube"; return Promise.resolve(); }),
		openGoogle: vi.fn(() => { screen = "google"; return Promise.resolve(); }),
		openChatGPT: vi.fn(() => { screen = "chatgpt"; return Promise.resolve(); }),
		close: vi.fn(() => { screen = null; return Promise.resolve(); }),
		screen: vi.fn(() => Promise.resolve(screen)),
		waitForResults: vi.fn().mockResolvedValue({ count: 3 }),
		results: vi.fn().mockResolvedValue({ count: 3 }),
		controlYouTube: vi.fn().mockResolvedValue(true),
		displayState: vi.fn().mockResolvedValue(undefined),
		skipAd: vi.fn().mockResolvedValue("skipped"),
		setFullscreen: vi.fn().mockResolvedValue(true),
		scrollSidebar: vi.fn().mockResolvedValue("scrolled"),
		submitSearchField: vi.fn().mockResolvedValue(null),
		scrollGoogle: vi.fn().mockResolvedValue(true),
		setTimer: vi.fn(),
		typeText: vi.fn().mockResolvedValue(true),
		showVoiceStatus: vi.fn().mockResolvedValue(undefined)
	};
	const youtubePanel = {
		available: false,
		opened: false,
		isPlaying: vi.fn().mockResolvedValue(false),
		typeText: vi.fn().mockResolvedValue(true),
		screen: vi.fn().mockResolvedValue("youtube-results"),
		waitForResults: vi.fn().mockResolvedValue({ count: 3 }),
		results: vi.fn().mockResolvedValue({ count: 3 }),
		controlYouTube: vi.fn().mockResolvedValue(true),
		skipAd: vi.fn().mockResolvedValue("skipped"),
		setFullscreen: vi.fn().mockResolvedValue(true),
		scrollSidebar: vi.fn().mockResolvedValue("scrolled"),
		submitSearchField: vi.fn().mockResolvedValue(null)
	};
	const readAssistantSettings = vi.fn().mockReturnValue(null);
	const playReply = vi.fn().mockResolvedValue(undefined);
	const speakReply = vi.fn((_text, _signal, playAudibly = (play) => play()) => playAudibly(playReply));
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
	helper.playReply = playReply;
	vi.stubEnv("MM_OLLAMA_URL", "http://dylan-pc.local:11434");
	vi.stubEnv("MM_OLLAMA_MODEL", "test-model");
	vi.stubEnv("MM_YOUTUBE_API_KEY", "");
	return helper;
}

/**
 * Enable the real idle controller with fake display power and call state.
 * @returns {object} The voice helper and display fakes.
 */
function setupDisplay () {
	vi.useFakeTimers();
	const power = vi.fn().mockResolvedValue(undefined);
	const call = vi.fn().mockResolvedValue(false);
	const motion = { start: vi.fn(), stop: vi.fn() };
	const helper = setupHelper(process, {
		"./display-idle.js": {
			DisplayIdle: class extends Display.DisplayIdle {
				constructor (settings) { super({ ...settings, setPower: power }); }
			},
			displaySettings: () => ({ idleSeconds: 10, env: {} })
		},
		"./display-call.js": { readBrowserCall: call },
		"./motion-wake.js": { createMotionWake: () => motion }
	});
	return { helper, power, call, motion };
}

/**
 * Attach a recognizer that acknowledges question and resume modes.
 * @param {object} helper Voice helper.
 * @param {boolean} holdMute Wait for the test to acknowledge mute mode.
 * @param {string[]} heldModes Additional modes to acknowledge manually.
 * @returns {EventEmitter} The simulated recognizer.
 */
function attachRecognizer (helper, holdMute = false, heldModes = []) {
	const recognizer = new EventEmitter();
	recognizer.stdin = {
		writable: true,
		write: vi.fn((mode) => {
			if ((mode !== "M" || !holdMute) && !heldModes.includes(mode)) queueMicrotask(() => helper.handleRecognition({ mode }));
		})
	};
	helper.recognizer = recognizer;
	return recognizer;
}

describe("voice command services", () => {
	it("keeps calendar controls responsive during silent reply synthesis", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		const started = Promise.withResolvers();
		const finishSynthesis = Promise.withResolvers();
		const playObsoleteReply = vi.fn();
		helper.speakReply.mockImplementationOnce(async (_message, signal, playAudibly = (play) => play()) => {
			started.resolve();
			await finishSynthesis.promise;
			if (!signal.aborted) await playAudibly(playObsoleteReply);
		});
		const say = (action) => helper.handleRecognition({ text: `hey magic ${action} calendar`, dictation: `${action} calendar`, wake: true });
		const actions = () => helper.sendSocketNotification.mock.calls
			.filter(([event]) => event === "VOICE_COMMAND").map(([, command]) => command);
		const opening = say("open");
		await started.promise;
		const mutedDuringSynthesis = recognizer.stdin.write.mock.calls.some(([mode]) => mode === "M");
		await helper.handleRecognition({ preview: "close calendar", wake: true });
		await helper.handleRecognition({ text: "[unk] close calendar" });
		const actionsAfterMissedWake = actions();
		await say("close");
		const actionsBeforeReply = actions();
		finishSynthesis.resolve();
		await opening;

		expect(mutedDuringSynthesis).toBe(false);
		expect(actionsAfterMissedWake).toEqual(["OPEN_CALENDAR"]);
		expect(actionsBeforeReply).toEqual(["OPEN_CALENDAR", "CLOSE_CALENDAR"]);
		expect(playObsoleteReply).not.toHaveBeenCalled();
		await say("open");
		expect(recognizer.stdin.write).toHaveBeenLastCalledWith("C");
		await say("close");
		expect(actions()).toEqual(["OPEN_CALENDAR", "CLOSE_CALENDAR", "OPEN_CALENDAR", "CLOSE_CALENDAR"]);
	});

	it("logs command stages only when timing is enabled and omits speech text", async () => {
		const logger = { info: vi.fn(), warn: vi.fn() };
		const helper = setupHelper(process, { logger });
		vi.stubEnv("MM_VOICE_TIMING", "");
		await helper.handleRecognition({ dictation: "open calendar", wake: true });
		expect(logger.info).not.toHaveBeenCalled();
		vi.stubEnv("MM_VOICE_TIMING", "1");
		await helper.handleRecognition({ text: "[unk] private words" });
		await helper.handleRecognition({ dictation: "close calendar", wake: true });
		const events = logger.info.mock.calls.map(([line]) => JSON.parse(line.slice("Voice timing ".length)));
		expect(events).toEqual(expect.arrayContaining([
			expect.objectContaining({ event: "rejected", reason: "unmatched-grammar" }),
			expect.objectContaining({ event: "match", action: "CLOSE_CALENDAR", wake: true }),
			expect.objectContaining({ event: "calendar-dispatch", action: "CLOSE_CALENDAR" })
		]));
		expect(JSON.stringify(events)).not.toContain("private words");
	});

	it("arms a calendar confirmation only after the readback and microphone acknowledgement", async () => {
		const calendar = { name: "G&D Shared", zone: "America/New_York", add: vi.fn().mockResolvedValue({}) };
		const helper = setupHelper(process, {
			"../calendar-panel/calendar-voice.js": {
				...CalendarVoice, editEvent: (...args) => CalendarVoice.editEvent(...args, calendar)
			}
		});
		const recognizer = attachRecognizer(helper, false, ["F"]);
		const started = Promise.withResolvers();
		const finishSynthesis = Promise.withResolvers();
		helper.speakReply.mockImplementationOnce(async (_message, signal, playAudibly = (play) => play()) => {
			started.resolve();
			await finishSynthesis.promise;
			if (!signal.aborted) await playAudibly(helper.playReply);
		});
		const sayYes = () => helper.handleRecognition({ dictation: "yes", dialogueContinuation: true });

		const asking = helper.handleRecognition({ wake: true, dictation: "add spin class tomorrow at six PM" });
		await started.promise;
		const duringSynthesis = sayYes();
		await Promise.resolve();
		const savesDuringSynthesis = calendar.add.mock.calls.length;
		finishSynthesis.resolve();
		await vi.waitFor(() => expect(recognizer.stdin.write).toHaveBeenLastCalledWith("F"));
		const beforeAcknowledgement = sayYes();
		await Promise.resolve();
		const savesBeforeAcknowledgement = calendar.add.mock.calls.length;
		await helper.handleRecognition({ mode: "F" });
		await Promise.all([asking, duringSynthesis, beforeAcknowledgement]);

		expect(savesDuringSynthesis).toBe(0);
		expect(savesBeforeAcknowledgement).toBe(0);
		await sayYes();
		expect(calendar.add).toHaveBeenCalledOnce();
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "VOICE_CALENDAR_REFRESH");
	});

	it("keeps a visible confirmation usable if reply preparation fails before playback", async () => {
		const calendar = { name: "G&D Shared", zone: "America/New_York", add: vi.fn().mockResolvedValue({}) };
		const helper = setupHelper(process, {
			"../calendar-panel/calendar-voice.js": {
				...CalendarVoice, editEvent: (...args) => CalendarVoice.editEvent(...args, calendar)
			}
		});
		const recognizer = attachRecognizer(helper);
		helper.speakReply.mockRejectedValueOnce(new Error("synthesis unavailable"));
		await helper.handleRecognition({ wake: true, dictation: "add spin class tomorrow at six PM" });
		expect(recognizer.stdin.write).toHaveBeenCalledExactlyOnceWith("F");
		expect(helper.dialogue.ready).toBe(true);
		expect(calendar.add).not.toHaveBeenCalled();
		await helper.handleRecognition({ dictation: "yes", dialogueContinuation: true });
		expect(calendar.add).toHaveBeenCalledOnce();
	});

	it("restores the configured HDMI rotation at startup without waiting for the microphone or standby", async () => {
		const rotation = { output: "HDMI-A-1", transform: "90" };
		vi.stubGlobal("config", { modules: [{ module: "voice-commands", config: { displayRotation: rotation } }] });
		const restoreDisplayRotation = vi.fn().mockResolvedValue(undefined);
		const helper = setupHelper({ platform: "linux", env: { MM_DISPLAY_IDLE_SECONDS: "0" } }, {
			"./display-idle.js": { ...Display, restoreDisplayRotation },
			"node:fs": { existsSync: () => false },
			logger: { warn: vi.fn() }
		});
		await helper.start();
		await helper.restoreDisplayRotation("HDMI-A-2");
		expect(restoreDisplayRotation).toHaveBeenCalledExactlyOnceWith(rotation);
		expect(helper.listening).toBe(false);
	});

	it("wakes on the wake phrase and opens the calendar from the same sentence", async () => {
		const { helper, power, motion } = setupDisplay();
		helper.setListening(true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(power.mock.calls).toEqual([[true], [false]]);
		expect(motion.start).toHaveBeenCalledOnce();
		expect(helper.listening).toBe(true);

		const waking = Promise.withResolvers();
		power.mockReturnValueOnce(waking.promise);
		await helper.handleRecognition({ preview: "open", wake: true });
		await helper.handleRecognition({ dictation: "open calendar", wake: true });
		expect(power).toHaveBeenLastCalledWith(true);
		expect(motion.stop).toHaveBeenCalled();
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "OPEN_CALENDAR");
		waking.resolve();
		await helper.stop();
	});

	it("holds standby during workouts, playback and calls, then sleeps with an idle YouTube tab", async () => {
		const { helper, power, call, motion } = setupDisplay();
		call.mockResolvedValue(true);
		helper.setListening(true);
		await vi.advanceTimersByTimeAsync(12_000);
		expect(power).toHaveBeenCalledExactlyOnceWith(true);
		call.mockResolvedValue(false);
		helper.socketNotificationReceived("DISPLAY_INHIBITOR", { name: "workout", active: true });
		await vi.advanceTimersByTimeAsync(12_000);
		expect(power).toHaveBeenCalledTimes(1);
		helper.youtubePanel.isPlaying.mockResolvedValue(true);
		helper.socketNotificationReceived("DISPLAY_INHIBITOR", { name: "workout", active: false });
		await vi.advanceTimersByTimeAsync(12_000);
		expect(power).toHaveBeenCalledTimes(1);
		helper.youtubePanel.isPlaying.mockResolvedValue(false);
		helper.publicYouTube.displayState.mockResolvedValue({ playing: true, interacted: false });
		await vi.advanceTimersByTimeAsync(12_000);
		expect(power).toHaveBeenCalledTimes(1);
		helper.publicYouTube.displayState.mockResolvedValue({ playing: false, interacted: false });
		await vi.advanceTimersByTimeAsync(12_000);
		expect(power.mock.calls).toEqual([[true], [false]]);

		call.mockResolvedValue(true);
		await vi.advanceTimersByTimeAsync(2000);
		expect(power.mock.calls).toEqual([[true], [false], [true]]);
		expect(motion.stop).toHaveBeenCalled();
		await helper.stop();
	});

	it("captures one question, calls local Ollama chat, and mutes the recognizer before speech", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper, true);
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
		expect(helper.playReply).not.toHaveBeenCalled();
		await helper.handleRecognition({ mode: "M" });
		await reply;

		const [url, options] = fetchMock.mock.calls[0];
		expect(url.href).toBe("http://dylan-pc.local:11434/api/chat");
		expect(options.method).toBe("POST");
		const payload = JSON.parse(options.body);
		expect(payload).toMatchObject({ model: "gemma:latest", stream: false });
		expect(payload.messages.map(({ role }) => role)).toEqual(["system", "user"]);
		expect(payload.messages[1]).toEqual({ role: "user", content: question });
		expect(helper.speakReply).toHaveBeenCalledExactlyOnceWith(answer, expect.any(AbortSignal), expect.any(Function));
		expect(helper.playReply).toHaveBeenCalledOnce();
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
		expect(helper.publicYouTube.open.mock.calls).toEqual([[], ["beginner Pilates & stretching"]]);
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

	it("opens YouTube in the bottom panel, scrolls, and verifies play one on YouTube", async () => {
		const helper = setupHelper();
		const recognizer = attachRecognizer(helper);
		helper.youtubePanel.available = true;
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const say = (dictation, dialogueContinuation = false, text) => helper.handleRecognition({ dictation, dialogueContinuation, text });

		await say("open youtube");
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", {
			action: "OPEN_YOUTUBE_PANEL", value: { action: "home", query: undefined }
		});
		expect(helper.speakReply).toHaveBeenLastCalledWith("What should I search for?", expect.any(AbortSignal), expect.any(Function));
		expect(recognizer.stdin.write.mock.calls).toEqual([["M"], ["F"]]);

		helper.youtubePanel.opened = true;
		await say("twenty minute cycling workout", true);
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", {
			action: "OPEN_YOUTUBE_PANEL", value: { action: "search", query: "twenty minute cycling workout" }
		});
		expect(helper.speakReply).toHaveBeenLastCalledWith("Say a number, part of a title, or scroll down.", expect.any(AbortSignal), expect.any(Function));
		await say("school down", true, "scroll down");
		await say("scroll up a bit on youtube", true);
		await say("volume up", true);
		expect(helper.speakReply).toHaveBeenLastCalledWith("Choose a video first, then adjust the volume.", expect.any(AbortSignal), expect.any(Function));
		helper.youtubePanel.results.mockResolvedValueOnce({ id: "first-visible-video" });
		let playback;
		helper.youtubePanel.controlYouTube.mockReturnValueOnce(new Promise((resolve) => { playback = resolve; }));
		const selecting = say("play 1 on youtube", true);
		await vi.waitFor(() => expect(helper.youtubePanel.controlYouTube).toHaveBeenCalledWith("play", "first-visible-video", expect.any(AbortSignal)));
		expect(helper.speakReply).not.toHaveBeenCalledWith("Playing.", expect.any(AbortSignal), expect.any(Function));
		playback(true);
		await selecting;
		expect(helper.speakReply).toHaveBeenLastCalledWith("Playing.", expect.any(AbortSignal), expect.any(Function));
		expect(helper.youtubePanel.results.mock.calls.map((args) => args.slice(0, 2))).toEqual([["scroll", 1], ["scroll", -1], ["select", 1]]);
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "ready", text: "Playing." });
		expect(recognizer.stdin.write).toHaveBeenLastCalledWith("C");

		helper.youtubePanel.screen.mockResolvedValue("youtube-video");
		await say("and now for the next exercise", true);
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "ready", text: "Playing." });
		helper.youtubePanel.controlYouTube.mockResolvedValueOnce({ volume: 65, muted: false, changed: true });
		await say("turn the volume up by fifteen percent", true);
		expect(helper.youtubePanel.controlYouTube).toHaveBeenLastCalledWith("volume-up", undefined, expect.any(AbortSignal), 15);
		expect(helper.speakReply).toHaveBeenLastCalledWith("Volume 65 percent.", expect.any(AbortSignal), expect.any(Function));
		await say("pause it", true);
		expect(helper.youtubePanel.controlYouTube).toHaveBeenLastCalledWith("pause", undefined, expect.any(AbortSignal), undefined);
		expect(helper.speakReply).toHaveBeenLastCalledWith("Paused.", expect.any(AbortSignal), expect.any(Function));
		await say("skid add", true);
		expect(helper.youtubePanel.skipAd).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
		expect(helper.speakReply).toHaveBeenLastCalledWith("Ad skipped.", expect.any(AbortSignal), expect.any(Function));
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
		expect(helper.publicYouTube.results).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		["no-ad", "There’s no ad playing."],
		["not-skippable", "YouTube hasn’t offered a Skip button for this ad."],
		["unavailable", "I couldn’t verify that the ad was skipped."]
	])("reports the %s result from the managed YouTube video", async (result, message) => {
		const helper = setupHelper();
		helper.publicYouTube.screen.mockResolvedValue("youtube-video");
		helper.publicYouTube.skipAd.mockResolvedValue(result);
		await helper.handleRecognition({ dictation: "skip the ad" });
		expect(helper.publicYouTube.skipAd).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
		expect(helper.dialogue.prompt).toBe(message);
	});

	it("offers a video selection when asked to skip an ad from YouTube results", async () => {
		const helper = setupHelper();
		helper.publicYouTube.screen.mockResolvedValue("youtube-results");
		await helper.handleRecognition({ dictation: "skip ad" });
		expect(helper.publicYouTube.skipAd).not.toHaveBeenCalled();
		expect(helper.dialogue.prompt).toBe("Choose a video first.");
	});

	it("includes skip ad in YouTube playback help", async () => {
		const helper = setupHelper();
		helper.publicYouTube.screen.mockResolvedValue("youtube-video");
		await helper.handleRecognition({ dictation: "help" });
		expect(helper.dialogue.prompt).toContain("skip ad");
		expect(helper.dialogue.prompt).toContain("full screen");
		expect(helper.dialogue.prompt).toContain("scroll the sidebar down");
	});

	it("enters and exits fullscreen and scrolls the sidebar in the active bottom panel", async () => {
		const helper = setupHelper();
		helper.youtubePanel.available = helper.youtubePanel.opened = true;
		helper.youtubePanel.screen.mockResolvedValue("youtube-video");
		await helper.handleRecognition({ dictation: "make it full screen" });
		expect(helper.youtubePanel.setFullscreen).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
		expect(helper.dialogue.prompt).toBe("Full screen. Say exit full screen to go back.");

		helper.youtubePanel.scrollSidebar.mockResolvedValueOnce("fullscreen");
		await helper.handleRecognition({ dictation: "scroll the sidebar down", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toBe("Say exit full screen to see the recommendations.");
		await helper.handleRecognition({ dictation: "exit full screen", dialogueContinuation: true });
		expect(helper.youtubePanel.setFullscreen).toHaveBeenLastCalledWith(false, expect.any(AbortSignal));
		expect(helper.dialogue.prompt).toBe("Exited full screen.");

		await helper.handleRecognition({ dictation: "scroll sidebar", dialogueContinuation: true });
		expect(helper.youtubePanel.scrollSidebar).toHaveBeenLastCalledWith(1, expect.any(AbortSignal));
		await helper.handleRecognition({ dictation: "scroll up", dialogueContinuation: true });
		expect(helper.youtubePanel.scrollSidebar).toHaveBeenLastCalledWith(-1, expect.any(AbortSignal));
		expect(helper.youtubePanel.results).not.toHaveBeenCalled();
		expect(helper.publicYouTube.setFullscreen).not.toHaveBeenCalled();
	});

	it("reports fullscreen failure or a sidebar boundary in dedicated Chromium", async () => {
		const helper = setupHelper();
		helper.publicYouTube.screen.mockResolvedValue("youtube-video");
		helper.publicYouTube.setFullscreen.mockResolvedValueOnce(false);
		await helper.handleRecognition({ dictation: "full screen" });
		expect(helper.dialogue.prompt).toBe("I couldn’t change YouTube’s full screen state.");
		helper.publicYouTube.scrollSidebar.mockResolvedValueOnce("edge");
		await helper.handleRecognition({ dictation: "scroll the sidebar up", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toBe("Start of the recommendations.");
	});

	it("types YouTube in Google, submits the displayed field, and accepts a one-sentence search", async () => {
		const helper = setupHelper();
		await helper.handleUtterance({ dictation: "open google" });
		await helper.handleUtterance({ dictation: "type YouTube", dialogueContinuation: true });
		expect(helper.publicYouTube.typeText).toHaveBeenCalledWith("YouTube", expect.any(AbortSignal));
		expect(helper.publicYouTube.openGoogle.mock.calls).toEqual([[]]);
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_FEEDBACK", { state: "query", text: "YouTube" });

		helper.publicYouTube.submitSearchField.mockResolvedValueOnce({ google: true, query: "YouTube" });
		await helper.handleUtterance({ dictation: "search", dialogueContinuation: true });
		await helper.handleUtterance({ dictation: "google New York pizza" });
		expect(helper.publicYouTube.openGoogle.mock.calls).toEqual([[], ["YouTube"], ["New York pizza"]]);
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
	});

	it("handles Google corrections, scrolling, and a follow-up search on YouTube", async () => {
		const helper = setupHelper();
		const say = (dictation, dialogueContinuation = true) => helper.handleRecognition({ dictation, dialogueContinuation });
		await say("open google", false);
		await say("type New York pasta");
		await say("I meant New York pizza");
		expect(helper.publicYouTube.typeText).toHaveBeenLastCalledWith("New York pizza", expect.any(AbortSignal));
		helper.publicYouTube.submitSearchField.mockResolvedValueOnce({ google: true, query: "New York pizza" });
		await say("search");
		expect(helper.publicYouTube.openGoogle).toHaveBeenLastCalledWith("New York pizza");
		await say("scroll down");
		expect(helper.publicYouTube.scrollGoogle).toHaveBeenCalledWith(1, expect.any(AbortSignal));
		await say("try that on youtube");
		expect(helper.publicYouTube.open).toHaveBeenCalledExactlyOnceWith("New York pizza");
		expect(helper.publicYouTube.results).not.toHaveBeenCalled();
	});

	it("waits for a matching saved-workout volume receipt before speaking the new level", async () => {
		const helper = setupHelper();
		helper.mirrorScreen = "workout";
		const request = helper.handleUtterance({ dictation: "set the volume to forty percent" });
		const isVolumeCommand = ([notification, body]) => notification === "VOICE_COMMAND" && body.action === "WORKOUT_VOLUME_SET";
		await vi.waitFor(() => expect(helper.sendSocketNotification.mock.calls.some(isVolumeCommand)).toBe(true));
		const [, { value }] = helper.sendSocketNotification.mock.calls.find(isVolumeCommand);
		expect(value.value).toBe(40);
		helper.socketNotificationReceived("WORKOUT_VOLUME_REPORT", { requestId: "previous", volume: 100 });
		expect(helper.dialogue).toBeNull();
		helper.socketNotificationReceived("WORKOUT_VOLUME_REPORT", { requestId: value.requestId, volume: 40, muted: false, changed: true });
		await request;
		expect(helper.dialogue.prompt).toBe("Volume 40 percent.");
	});

	it("changes the default playback speaker only when asked and reads back the new level", async () => {
		let volume = 0.5;
		const execFile = vi.fn((_tool, [command], _options, callback) => {
			if (command === "set-volume") volume += 0.05;
			callback(null, `Volume: ${volume.toFixed(2)}\n`);
		});
		const helper = setupHelper(process, { "node:child_process": { execFile } });
		await helper.handleUtterance({ dictation: "speaker volume up" });
		expect(execFile.mock.calls.map(([tool, args]) => [tool, ...args])).toEqual([
			["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"],
			["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%+", "--limit", "1.0"],
			["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"]
		]);
		expect(helper.dialogue.prompt).toBe("Speaker volume 55 percent.");
	});

	it("switches from Google to the calendar and accepts another day without a wake phrase", async () => {
		const helper = setupHelper();
		helper.calendarEvents = [];
		await helper.handleRecognition({ dictation: "open google" });
		await helper.handleRecognition({ dictation: "open calendar", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "OPEN_CALENDAR");
		await helper.handleRecognition({ dictation: "what’s on today", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toBe("There are no events today.");
		await helper.handleRecognition({ dictation: "what about tomorrow", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toBe("There are no events tomorrow.");
		await helper.handleRecognition({ dictation: "Friday", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toMatch(/There are no events Friday/);
		expect(helper.publicYouTube.typeText).not.toHaveBeenCalled();
	});

	it("opens calendar views for this week, a specific date and next week", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-28T01:00:00Z"));
		const helper = setupHelper();
		await helper.handleRecognition({ dictation: "show me the calendar in week view" });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "week", date: "2026-11-27" } });
		expect(helper.dialogue.prompt).toBe("Showing the week of November 22.");
		await helper.handleRecognition({ dictation: "day view for December third", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "day", date: "2026-12-03" } });
		expect(helper.dialogue.prompt).toBe("Showing Thursday, December 3.");
		await helper.handleRecognition({ dictation: "next week", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "week", date: "2026-12-04" } });
		expect(helper.dialogue.prompt).toBe("Showing the week of November 29.");
		await helper.handleRecognition({ dictation: "day", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "day", date: "2026-11-27" } });
	});

	it("clarifies an incomplete calendar date and opens the requested view after a date reply", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-28T01:00:00Z"));
		const helper = setupHelper();
		await helper.handleRecognition({ dictation: "week view for the third" });
		expect(helper.dialogue.prompt).toBe("Which date? Say a weekday, or a date like December third.");
		expect(helper.sendSocketNotification).not.toHaveBeenCalledWith("VOICE_COMMAND", expect.anything());
		await helper.handleRecognition({ dictation: "December third", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "week", date: "2026-12-03" } });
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
		await helper.handleRecognition({ dictation: "type" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "followup", text: "Say what to type." });
		await helper.handleRecognition({ dictation: "close all open windows", dialogueContinuation: true });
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
		const recognizer = attachRecognizer(helper, true);
		helper.readAssistantSettings.mockReturnValue({ enabled: true, url: "http://dylan-pc.local:11434", model: "gemma:latest" });
		helper.playReply.mockRejectedValueOnce(new Error("No audio output"));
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

	it("publishes a wake preview, asks for a search, and shows the recognized query", async () => {
		const helper = setupHelper();
		await helper.handleRecognition({ text: "talking in the background" });
		expect(helper.sendSocketNotification).not.toHaveBeenCalled();
		await helper.handleRecognition({ preview: "search for" });
		expect(helper.publicYouTube.showVoiceStatus).toHaveBeenLastCalledWith("listening", "");
		await helper.handleRecognition({ dictation: "search for" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "followup", text: "What should I search for?" });
		await helper.handleRecognition({ dictation: "beginner Pilates", dialogueContinuation: true });
		expect(helper.publicYouTube.showVoiceStatus).toHaveBeenCalledWith("query", "beginner Pilates");
		expect(helper.publicYouTube.open).toHaveBeenCalledExactlyOnceWith("beginner Pilates");
	});

	it("repeats and retries a prompt, then drops a cancelled or timed-out conversation", async () => {
		const helper = setupHelper();
		await helper.handleRecognition({ dictation: "open youtube" });
		await helper.handleRecognition({ dictation: "repeat that", dialogueContinuation: true });
		await helper.handleRecognition({ dictation: "try again", dialogueContinuation: true });
		const prompts = helper.sendSocketNotification.mock.calls.filter(([, value]) => value?.state === "followup");
		expect(prompts).toHaveLength(3);
		expect(prompts.every(([, value]) => value.text === "What should I search for?")).toBe(true);

		await helper.handleRecognition({ dictation: "cancel", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "reply", text: "Cancelled." });
		expect(helper.dialogue).toBeNull();
		await helper.handleRecognition({ dictation: "open youtube" });
		await helper.handleRecognition({ followupTimedOut: true, dialogue: true });
		await helper.handleUtterance({ dictation: "stretching", dialogueContinuation: true });
		expect(helper.publicYouTube.open.mock.calls).toEqual([[], []]);
		expect(helper.dialogue).toBeNull();
	});

	it("offers up to three screen commands at a time, then more", async () => {
		const helper = setupHelper();
		helper.publicYouTube.screen.mockResolvedValue("youtube-results");
		await helper.handleRecognition({ dictation: "what can I say" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "followup", text: "Try “play number two”, or “scroll down”, or “scroll up”."
		});
		await helper.handleRecognition({ dictation: "more", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", {
			state: "followup", text: "Try “search YouTube for beginner Pilates”, or “close youtube”, or “back to mirror”."
		});
	});

	it("reports unavailable weather and cancels a ninety-second timer", async () => {
		const helper = setupHelper();
		await helper.handleRecognition({ dictation: "will it rain today" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "followup", text: "The forecast is unavailable." });
		await helper.handleRecognition({ dictation: "what about tomorrow", dialogueContinuation: true });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "followup", text: "The forecast is unavailable." });

		await helper.handleRecognition({ dictation: "set a 90-second rest timer" });
		expect(helper.timerEndsAt - Date.now()).toBeGreaterThan(89_000);
		await helper.handleRecognition({ dictation: "how much time is left" });
		expect(helper.sendSocketNotification).toHaveBeenLastCalledWith("VOICE_FEEDBACK", { state: "reply", text: "1 minute and 30 seconds left." });
		await helper.handleRecognition({ dictation: "cancel timer" });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_TIMER", 0);
		expect(helper.timerEndsAt).toBe(0);
	});

	it("uses the forecast location and temperature units and rejects stale data", () => {
		const now = Date.parse("2026-11-27T02:00:00Z");
		const forecast = {
			receivedAt: now,
			tempUnits: "imperial",
			forecast: [
				{ date: Date.parse("2026-11-26T05:00:00Z"), timeZone: "America/New_York", maxTemperature: 10, rain: 0, showers: 2 },
				{ date: Date.parse("2026-11-27T05:00:00Z"), timeZone: "America/New_York", maxTemperature: 20, rain: 0 }
			]
		};
		expect(MirrorAnswers.weatherAnswer({ forecast }, "WEATHER_HIGH", false, now)).toBe("The high today is 50 degrees Fahrenheit.");
		expect(MirrorAnswers.weatherAnswer({ forecast }, "WEATHER_RAIN", false, now)).toBe("Rain is forecast today.");
		expect(MirrorAnswers.weatherAnswer({ forecast }, "WEATHER_HIGH", true, now)).toBe("The high tomorrow is 68 degrees Fahrenheit.");
		expect(MirrorAnswers.weatherAnswer({ forecast }, "WEATHER_RAIN", false, now + 31 * 60_000)).toBe("The forecast is out of date.");
	});

	it("asks only for AM or PM and refreshes the calendar after a confirmed save", async () => {
		const calendar = { name: "Giulia and Dylan", zone: "America/New_York", add: vi.fn().mockResolvedValue({}) };
		const helper = setupHelper(process, {
			"../calendar-panel/calendar-voice.js": {
				...CalendarVoice, editEvent: (...args) => CalendarVoice.editEvent(...args, calendar)
			}
		});
		await helper.handleRecognition({ dictation: "add spin class tomorrow at six" });
		expect(helper.dialogue.prompt).toBe("A.M. or P.M.?");
		await helper.handleRecognition({ dictation: "p m", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toMatch(/Save spin class on Giulia and Dylan, .+ at 6:00 PM, for one hour\?/);
		expect(calendar.add).not.toHaveBeenCalled();
		await helper.handleRecognition({ dictation: "yes", dialogueContinuation: true });
		const [title, start, end] = calendar.add.mock.calls[0];
		expect(title).toBe("spin class");
		expect(start.format("HH:mm")).toBe("18:00");
		expect(end.format("HH:mm")).toBe("19:00");
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "VOICE_CALENDAR_REFRESH");
	});

	it("opens the calendar and moves a timed occurrence using the free-dictation listener", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-28T01:00:00Z"));
		const event = {
			id: "spin_occurrence",
			recurringEventId: "spin",
			etag: "occurrence-version",
			summary: "Spin class",
			start: { dateTime: "2026-11-28T18:00:00-05:00" },
			end: { dateTime: "2026-11-28T19:00:00-05:00" }
		};
		const calendar = { name: "Family", zone: "America/New_York", list: vi.fn().mockResolvedValue([event]), move: vi.fn().mockResolvedValue({}) };
		const helper = setupHelper(process, {
			"../calendar-panel/calendar-voice.js": {
				...CalendarVoice, editEvent: (...args) => CalendarVoice.editEvent(...args, calendar)
			}
		});
		attachRecognizer(helper);
		await helper.handleRecognition({ dictation: "open calendar" });
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "OPEN_CALENDAR");
		await helper.handleRecognition({ dictation: "move tomorrow s spin class to eight p m", dialogueContinuation: true });
		expect(helper.dialogue.prompt).toContain("8:00 PM to 9:00 PM?");
		expect(calendar.move).not.toHaveBeenCalled();
		await helper.handleRecognition({ dictation: "yes", dialogueContinuation: true });
		expect(calendar.move).toHaveBeenCalledOnce();
		expect(calendar.move.mock.calls[0][0]).toBe(event);
		expect(helper.speakReply).toHaveBeenLastCalledWith("Event moved.", expect.any(AbortSignal), expect.any(Function));
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "VOICE_CALENDAR_REFRESH");
	});

	it("offers numbered calendar matches, accepts cancellation, and only deletes the confirmed occurrence", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-28T01:00:00Z"));
		const first = { id: "series1_instance", recurringEventId: "series1", etag: "first", summary: "Spin Class", start: { dateTime: "2026-11-28T08:00:00-05:00" } };
		const second = { id: "series2_instance", recurringEventId: "series2", etag: "second", summary: "Spin Class", start: { dateTime: "2026-11-28T18:00:00-05:00" } };
		const calendar = { name: "Giulia and Dylan", zone: "America/New_York", list: vi.fn().mockResolvedValue([first, second]), remove: vi.fn() };
		const helper = setupHelper(process, {
			"../calendar-panel/calendar-voice.js": {
				...CalendarVoice, editEvent: (...args) => CalendarVoice.editEvent(...args, calendar)
			}
		});
		const selectSecond = async () => {
			await helper.handleRecognition({ dictation: "remove spin class on Saturday" });
			expect(helper.dialogue.prompt).toMatch(/Which one\? 1, Spin Class.+8:00 AM. 2, Spin Class.+6:00 PM\./);
			await helper.handleRecognition({ dictation: "the second one", dialogueContinuation: true });
			expect(helper.dialogue.prompt).toBe("Remove Spin Class, Saturday, November 28, at 6:00 PM from Giulia and Dylan?");
		};
		await selectSecond();
		await helper.handleRecognition({ dictation: "no", dialogueContinuation: true });
		expect(calendar.remove).not.toHaveBeenCalled();
		await selectSecond();
		await helper.handleRecognition({ dictation: "yes", dialogueContinuation: true });
		expect(calendar.remove).toHaveBeenCalledExactlyOnceWith(second);
		expect(helper.sendSocketNotification).toHaveBeenCalledWith("VOICE_COMMAND", "VOICE_CALENDAR_REFRESH");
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
		await helper.handleUtterance({ dictation: "put on the one way down the list" });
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
		expect(helper.publicYouTube.open.mock.calls).toEqual([[], [query]]);
		expect(helper.publicYouTube.close).toHaveBeenCalledTimes(1);
	});

	it("routes a wake-addressed short search to the browser context even with an API key", async () => {
		const helper = setupHelper();
		vi.stubEnv("MM_YOUTUBE_API_KEY", "test-key");
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const query = "20-minute beginner Pilates & stretching";
		await helper.handleUtterance({ text: `search for ${query}` });
		expect(helper.publicYouTube.open).not.toHaveBeenCalled();
		await helper.handleUtterance({ dictation: `search for ${query}` });
		expect(helper.publicYouTube.open).toHaveBeenCalledExactlyOnceWith(query);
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
		expect(helper.publicYouTube.open.mock.calls).toEqual([[], ["Ella Fitzgerald"]]);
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
