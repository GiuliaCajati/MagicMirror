const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { choiceNumber, commandGrammar, fastCalendarCommands, helpExample, interpretUtterance, matchCommand, normalizeSpeech, volumeActions, wakePhrases } = require("./command-matcher.js");
const { askOllama, searchYouTube } = require("./voice-services.js");
const { readAssistantSettings } = require("./assistant-settings.js");
const { askAssistant, playChime, speakReply } = require("./assistant-service.js");
const { publicYouTube: publicBrowser } = require("../workout/youtube-browser.js");
const { youtubePanel } = require("../workout/youtube-panel.js");
const { normalizeEvents } = require("../calendar-panel/calendar-utils.js");
const { calendarAnswer, calendarDayRequest, calendarEditingConfigured, editEvent, resolveCalendarDay } = require("../calendar-panel/calendar-voice.js");
const { durationLabel, timerDuration, weatherAnswer } = require("./mirror-answers.js");
const { DisplayIdle, displaySettings, restoreDisplayRotation } = require("./display-idle.js");
const { readBrowserCall } = require("./display-call.js");
const { createMotionWake } = require("./motion-wake.js");


const dataDir = join(__dirname, ".voice-data");
const python = join(dataDir, ".venv", "bin", "python");
const model = join(dataDir, "model");
const dictation = join(dataDir, "dictation-model");
const RECORDER_FAILURE = 75;
const RETRY_DELAY = 10_000;
const AUDIO_DRAIN_MS = 350;
const DISPLAY_MEDIA_POLL_MS = 2000;
const rendererDisplayInhibitors = new Set(["workout", "mirror-video", "workout-timer"]);
const RESULT_HINT = "Say a number, part of a title, or scroll down.";
const wakeOnlyActions = new Set(["PHONE_A_FRIEND", "RESTART_MIRROR", "REBOOT_PI"]);
const calendarEditActions = new Set(["ADD_EVENT", "MOVE_EVENT", "REMOVE_EVENT"]);
const isCommandTurn = (turn) => turn?.commands && !turn.answer;
const videoActions = {
	START_VIDEO: "play", PLAY_MEDIA: "play", RESUME_WORKOUT: "play", PAUSE_WORKOUT: "pause",
	REWIND_WORKOUT: "rewind", ADVANCE_WORKOUT: "advance", ...volumeActions
};
const screenHelp = {
	home: ["OPEN_CALENDAR", "WEATHER_NOW", "OPEN_YOUTUBE", "OPEN_GOOGLE", "START_WORKOUT", "SET_TIMER"],
	calendar: ["CALENDAR_WEEK_VIEW", "CALENDAR_DAY_VIEW", "CALENDAR_NEXT", "CALENDAR_NEXT_WEEK_VIEW", "CALENDAR_TOMORROW", "CALENDAR_DAY", ...calendarEditActions, "CLOSE_CALENDAR"],
	workout: ["PAUSE_WORKOUT", "WORKOUT_VOLUME_UP", "SET_TIMER", "RESUME_WORKOUT", "WORKOUT_VOLUME_DOWN", "STOP_WORKOUT"],
	google: ["TYPE_TEXT", "SEARCH_CURRENT_SITE", "SCROLL_DOWN", "SEARCH_LAST_YOUTUBE", "CLOSE_BROWSER"],
	chatgpt: ["TYPE_TEXT", "CLOSE_BROWSER"],
	youtube: ["SEARCH_YOUTUBE", "CLOSE_YOUTUBE", "CLOSE_BROWSER"],
	"youtube-results": ["PLAY_YOUTUBE_RESULT", "SCROLL_DOWN", "SCROLL_UP", "SEARCH_YOUTUBE", "CLOSE_YOUTUBE", "CLOSE_BROWSER"],
	"youtube-video": ["YOUTUBE_FULLSCREEN", "YOUTUBE_SIDEBAR_DOWN", "SKIP_YOUTUBE_AD", "YOUTUBE_EXIT_FULLSCREEN", "YOUTUBE_SIDEBAR_UP", "BACK_TO_RESULTS", "WORKOUT_VOLUME_UP", "WORKOUT_VOLUME_DOWN", "WORKOUT_VOLUME_SET", "WORKOUT_MUTE", "SPEAKER_VOLUME_UP", "PAUSE_WORKOUT", "RESUME_WORKOUT", "CLOSE_YOUTUBE"]
};
const elapsedMs = (started) => Math.round(performance.now() - started);

function correctedText (text) {
	return text.replace(/^(?:no[ ,]+)?(?:actually|i meant|make that)(?:[ ,]+|$)/i, "").trim();
}

function volumeReply (action, state) {
	if (!Number.isFinite(state?.volume) || state.volume < 0 || state.volume > 100) return "I couldn’t verify the video volume.";
	const volume = Math.round(state.volume);
	if (state.muted) return action === "WORKOUT_MUTE" ? "Muted." : `Muted. The volume is set to ${volume} percent.`;
	if (action === "WORKOUT_UNMUTE") return `Unmuted. Volume ${volume} percent.`;
	if (!state.changed && action === "WORKOUT_VOLUME_UP" && volume === 100) return "The video is at full volume. Say speaker volume up to turn up the mirror.";
	if (!state.changed && action === "WORKOUT_VOLUME_DOWN" && volume === 0) return "The video volume is already at zero.";
	return `Volume ${volume} percent.`;
}

module.exports = NodeHelper.create({
	async start () {
		this.listening = false;
		this.stopping = false;
		if (process.platform !== "linux") return;
		const rotation = global.config?.modules?.find(({ module, disabled }) => module === "voice-commands" && !disabled)?.config?.displayRotation;
		if (rotation) {
			this.restoreDisplayRotation = async (output = rotation.output) => {
				if (output !== rotation.output) return;
				try {
					await restoreDisplayRotation(rotation);
				} catch (error) {
					Log.warn(`Mirror display rotation: ${error.message}`);
				}
			};
			await this.restoreDisplayRotation();
		}
		if (this.stopping) return;
		if (!existsSync(python) || !existsSync(join(model, "am", "final.mdl"))) {
			Log.warn("Voice commands need setup. Run bash modules/voice-commands/setup.sh on the mirror.");
			return;
		}
		this.startRecognizer();
	},

	startRecognizer () {
		const dictationPath = existsSync(join(dictation, "am", "final.mdl")) ? dictation : model;
		if (dictationPath === model) Log.info("Run voice-commands/setup.sh to install the larger dictation model for event titles and searches.");
		const recognizerArgs = [join(__dirname, "recognize.py"), model, dictationPath, JSON.stringify(commandGrammar), JSON.stringify(wakePhrases), JSON.stringify(fastCalendarCommands)];
		const recognizer = spawn(python, recognizerArgs, {
			stdio: ["pipe", "pipe", "pipe"]
		});
		this.recognizer = recognizer;
		recognizer.stdin.on("error", () => {});
		const output = createInterface({ input: recognizer.stdout, crlfDelay: Infinity });
		output.on("line", (line) => {
			if (this.stopping) return;
			this.handleRecognition(JSON.parse(line)).catch((error) => Log.warn(`Voice command failed: ${error.message}`));
		});
		const errors = createInterface({ input: recognizer.stderr, crlfDelay: Infinity });
		errors.on("line", (line) => Log.warn(`Voice commands: ${line}`));
		recognizer.on("error", (error) => Log.warn(`Voice commands could not start: ${error.message}`));
		recognizer.on("close", (code) => {
			this.recognizer = null;
			this.dialogue = null;
			this.pendingCommand?.abort();
			this.cancelAssistant();
			this.setListening(false);
			if (!this.stopping && (code === RECORDER_FAILURE || this.restartRecognizer)) {
				this.restartRecognizer = false;
				this.retryTimer = setTimeout(() => this.startRecognizer(), RETRY_DELAY);
			}
		});
	},

	async handleRecognition (utterance) {
		if (utterance.mode) {
			this.recognizer?.emit(`voice-mode:${utterance.mode}`);
			return;
		}
		if (this.playingAudio) {
			if (utterance.dictation || utterance.text) this.traceVoice("rejected", { reason: "speaker-active" });
			return;
		}
		if (utterance.wake === true) this.noteDisplayActivity();
		if (utterance.followupTimedOut) {
			if (this.dialogue?.ready === false) return;
			if (utterance.dialogue) this.dialogue = null;
			this.showFeedback("clear");
			return;
		}
		if (utterance.assistantTimedOut) {
			if (this.assistantTurn?.phase === "listening") {
				this.cancelAssistant();
				this.showFeedback("assistant-error", "I didn’t hear a question. Say “phone a friend” to try again.");
			}
			return;
		}
		if (utterance.assistantQuestion) {
			await this.answerAssistant(utterance.assistantQuestion);
			return;
		}
		if (utterance.listening) {
			this.setListening(true);
			return;
		}
		if (typeof utterance.preview === "string") {
			if (!utterance.wake && this.dialogue?.ready === false) return;
			const state = this.assistantTurn?.phase === "listening" ? "assistant-listening" : "listening";
			this.showFeedback(state, utterance.preview);
			return;
		}
		if (utterance.awaiting === "command" && utterance.wake && this.dialogue?.ready === false) {
			this.pendingCommand?.abort();
			this.dialogue = null;
		}
		if (this.dialogue?.ready === false) return this.handleUtterance(utterance);
		if (utterance.dialogueContinuation && (!this.dialogue || isCommandTurn(this.dialogue))) return this.handleUtterance(utterance);
		if (utterance.awaiting === "command") this.showFeedback(utterance.awaiting);
		else if (utterance.dictation) this.showFeedback("heard", utterance.dictation);
		else if (this.feedbackState === "listening") this.showFeedback("clear");
		await this.handleUtterance(utterance);
	},

	traceVoice (event, details) {
		if (process.env.MM_VOICE_TIMING === "1") Log.info(`Voice timing ${JSON.stringify({ event, ...details })}`);
	},

	showFeedback (state, text = "") {
		this.sendSocketNotification("VOICE_FEEDBACK", { state, text });
		if (!state.endsWith("listening") || this.feedbackState !== state) {
			const browserText = ["query", "reply", "followup", "ready"].includes(state) ? text : "";
			publicBrowser.showVoiceStatus(state, browserText).catch(() => {});
		}
		this.feedbackState = state;
	},

	async handleUtterance (utterance) {
		const turn = this.dialogue;
		if (utterance.dialogueContinuation && !turn) return this.traceVoice("rejected", { reason: "no-active-follow-up" });
		const started = performance.now();
		const { command: decoded, request } = interpretUtterance(utterance);
		const day = !decoded && request && calendarDayRequest(request);
		const command = decoded ?? (day && !resolveCalendarDay(request) ? { action: "CALENDAR_DAY", value: day } : null);
		const action = command?.action ?? command;
		if (turn?.ready === false && (!utterance.wake || !command)) {
			return this.traceVoice("rejected", { reason: "prompt-pending" });
		}
		const commandTurn = utterance.dialogueContinuation && isCommandTurn(turn);
		if (commandTurn && (!command || wakeOnlyActions.has(action))) {
			return this.traceVoice("rejected", { reason: command ? "wake-required" : "no-matching-follow-up-command" });
		}
		if (commandTurn) this.showFeedback("heard", utterance.dictation);
		if (utterance.dialogueContinuation && wakeOnlyActions.has(action)) {
			return this.resumeRecognizer(this.recognizer, turn.mode);
		}
		const answer = turn && utterance.dictation?.trim() && (utterance.dialogueContinuation || !command);
		const { MM_OLLAMA_URL, MM_OLLAMA_MODEL } = process.env;
		if (!action && !answer && !request) {
			if (utterance.text && !utterance.awaiting) this.traceVoice("rejected", { reason: "unmatched-grammar", ms: elapsedMs(started) });
			return;
		}
		this.traceVoice("match", { action: action ?? (answer ? "dialogue-answer" : "unmatched"), wake: utterance.wake === true, ms: elapsedMs(started) });
		if (!utterance.wake && (action || answer)) this.noteDisplayActivity();

		this.pendingCommand?.abort();
		this.pendingCommand = new AbortController();
		const { signal } = this.pendingCommand;
		this.dialogue = null;
		try {
			if (action === "CANCEL") {
				this.cancelAssistant();
				return await this.reply(this.calendarSaving ? "The calendar change was already submitted." : "Cancelled.", signal);
			}
			if (action === "REPEAT" || action === "TRY_AGAIN") {
				if (action === "TRY_AGAIN" && turn?.retry) return await turn.retry(signal);
				if (turn) return await this.ask(turn.prompt || this.lastReply || "I’m listening.", turn.answer, signal, turn.retry, turn.commands, turn.mode);
				if (action === "TRY_AGAIN") {
					const screen = await this.youtubeTarget().screen();
					if (screen === "google") return await this.promptGoogle(signal);
					if (screen?.startsWith("youtube")) return await this.promptSearch(signal);
				}
				return await this.reply(this.lastReply ?? "There’s nothing to repeat.", signal);
			}
			if (answer && !turn.commands && ["HELP", "MORE_HELP"].includes(action)) {
				return await this.ask(turn.prompt, turn.answer, signal, turn.retry);
			}
			if (answer && (!turn.commands || !command)) {
				if (turn.answer) return await turn.answer(request ?? answer, signal, command);
				this.showFeedback("clear");
				return;
			}
			if (!command && (this.youtubeQuery || youtubePanel.opened) && await this.youtubeTarget().screen() === "youtube-results") {
				if (!signal.aborted) return await this.selectYouTube(choiceNumber(request) ?? request, signal);
				return;
			}
			const fallback = !turn && !command && MM_OLLAMA_URL && MM_OLLAMA_MODEL && readAssistantSettings()?.enabled !== false;
			const selected = command ?? (fallback && !signal.aborted && await askOllama(request, MM_OLLAMA_URL, MM_OLLAMA_MODEL, signal));
			if (selected && !signal.aborted) await this.runCommand(selected, signal, utterance.dictation !== undefined);
		} catch (error) {
			if (signal.aborted) return;
			Log.warn(`Voice command failed: ${error.message}`);
			await this.reply(calendarEditActions.has(action)
				? "Google Calendar is unavailable." : "I couldn’t complete that. Please try again.", signal);
		}
	},

	async runCommand (command, signal, conversational = true) {
		const action = command.action ?? command;
		const value = command.value;
		switch (action) {
			case "PHONE_A_FRIEND": return this.beginAssistant();
			case "RESTART_MIRROR":
			case "REBOOT_PI": return this.runSystemCommand(action);
			case "HELP":
			case "MORE_HELP": return this.speakHelp(action === "MORE_HELP", signal);
			case "SPEAKER_VOLUME_UP":
			case "SPEAKER_VOLUME_DOWN": return this.changeSpeakerVolume(action === "SPEAKER_VOLUME_UP", signal);
			case "CLOSE_ALL_WINDOWS":
			case "CLOSE_BROWSER":
				this.sendSocketNotification("VOICE_COMMAND", "STOP_WORKOUT");
				this.sendSocketNotification("VOICE_COMMAND", "CLOSE_CALENDAR");
				return publicBrowser.close();
			case "CLOSE_YOUTUBE": {
				this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
				this.closeYouTubePanel();
				const screen = await publicBrowser.screen();
				if (screen?.startsWith("youtube")) await publicBrowser.close();
				return;
			}
			case "OPEN_GOOGLE":
				this.closeYouTubePanel();
				await publicBrowser.openGoogle();
				return this.promptGoogle(signal);
			case "SEARCH_GOOGLE":
				this.closeYouTubePanel();
				return this.searchGoogle(value, signal);
			case "SEARCH_LAST_GOOGLE":
			case "SEARCH_LAST_YOUTUBE": {
				const google = action === "SEARCH_LAST_GOOGLE";
				const field = await this.youtubeTarget().submitSearchField(signal);
				const query = field?.query || this.lastSearch;
				if (signal.aborted) return;
				if (!query) return this.runCommand(google ? "OPEN_GOOGLE" : "OPEN_YOUTUBE", signal);
				return this.runCommand({ action: google ? "SEARCH_GOOGLE" : "SEARCH_YOUTUBE", value: query }, signal);
			}
			case "OPEN_CHATGPT":
				this.closeYouTubePanel();
				return publicBrowser.openChatGPT();
			case "OPEN_YOUTUBE":
				this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
				await this.openYouTube(undefined, signal);
				return this.promptSearch(signal);
			case "SEARCH_CURRENT_SITE":
				return this.searchCurrent(value, signal);
			case "TYPE_TEXT":
				if (value) return this.typeText(value, signal);
				return this.ask("Say what to type.", (text, nextSignal) => this.typeText(text, nextSignal), signal);
			case "PLAY_YOUTUBE":
				if (await this.youtubeTarget().screen() === "youtube-results") return this.selectYouTube(value, signal);
				return this.searchYouTube(value, signal);
			case "SEARCH_YOUTUBE": return this.searchYouTube(value, signal);
			case "SKIP_YOUTUBE_AD": return this.skipYouTubeAd(signal);
			case "YOUTUBE_FULLSCREEN":
			case "YOUTUBE_EXIT_FULLSCREEN":
				return this.setYouTubeFullscreen(action === "YOUTUBE_FULLSCREEN", signal);
			case "SHOW_YOUTUBE_RESULTS": {
				const results = await searchYouTube(value, process.env.MM_YOUTUBE_API_KEY, signal);
				if (signal.aborted) return;
				if (!results.length) return this.searchYouTube(value, signal);
				await publicBrowser.close();
				if (!signal.aborted) this.sendSocketNotification("VOICE_COMMAND", { action: "YOUTUBE_RESULTS", value: results });
				return;
			}
			case "PLAY_YOUTUBE_RESULT":
				if (await this.youtubeTarget().screen() === "youtube-results") return this.selectYouTube(value, signal);
				break;
			case "SCROLL_UP":
			case "SCROLL_DOWN":
			case "YOUTUBE_SIDEBAR_UP":
			case "YOUTUBE_SIDEBAR_DOWN": {
				const target = this.youtubeTarget();
				const direction = action.endsWith("_DOWN") ? 1 : -1;
				const screen = await target.screen();
				if (signal.aborted) return;
				if (screen === "youtube-video") return this.scrollYouTubeSidebar(target, direction, signal);
				if (action.startsWith("YOUTUBE_SIDEBAR")) {
					return screen === "youtube-results"
						? this.listenForResult(signal, "Choose a video to see its recommendations.")
						: this.listenForCommands("Open a YouTube video to see its recommendations.", signal);
				}
				if (screen === "google") {
					const scrolled = await publicBrowser.scrollGoogle(direction, signal);
					return this.listenForGoogle(scrolled ? "" : "I couldn’t scroll Google.", signal);
				}
				const results = await target.results("scroll", direction, signal);
				if (!results) return this.reply("Open YouTube search results first.", signal);
				return this.listenForResult(signal, results.count ? "" : "No numbered videos are visible.");
			}
			case "BACK_TO_RESULTS":
				if (await this.youtubeTarget().screen() === "google") {
					return this.googleQuery ? this.searchGoogle(this.googleQuery, signal) : this.promptGoogle(signal);
				}
				return this.youtubeQuery ? this.searchYouTube(this.youtubeQuery, signal) : this.promptSearch(signal);
			case "OPEN_CALENDAR": {
				this.weatherTopic = null;
				this.calendarTopic = Date.now();
				const started = performance.now();
				await publicBrowser.close();
				if (signal.aborted) return;
				this.sendSocketNotification("VOICE_COMMAND", action);
				this.traceVoice("calendar-dispatch", { action, browserCloseMs: elapsedMs(started) });
				if (conversational) return this.listenForCalendar("Calendar’s open.", signal);
				return;
			}
			case "CLOSE_CALENDAR":
				if (!signal.aborted) {
					this.sendSocketNotification("VOICE_COMMAND", action);
					this.traceVoice("calendar-dispatch", { action });
				}
				return;
			case "CALENDAR_DAY_VIEW":
			case "CALENDAR_WEEK_VIEW":
			case "CALENDAR_NEXT_WEEK_VIEW":
				return this.showCalendarView(action === "CALENDAR_DAY_VIEW" ? "day" : "week", action === "CALENDAR_NEXT_WEEK_VIEW" ? "next week" : value, signal);
			case "CALENDAR_NEXT":
			case "CALENDAR_TOMORROW":
			case "CALENDAR_DAY":
				return this.readCalendar(value ?? (action === "CALENDAR_TOMORROW" ? "tomorrow" : "next"), signal);
			case "ADD_EVENT":
			case "MOVE_EVENT":
			case "REMOVE_EVENT":
				return editEvent(action, value, {
					ask: (prompt, answer, activeSignal, retry) => this.ask(prompt, answer, activeSignal, retry),
					reply: (text, activeSignal, changed) => changed ? this.listenForCalendar(text, activeSignal) : this.reply(text, activeSignal),
					commit: async (operation) => {
						if (this.calendarSaving) throw new Error("A calendar change is already in progress");
						this.calendarSaving = true;
						try {
							await operation();
						} finally {
							this.calendarSaving = false;
						}
					},
					refresh: () => this.sendSocketNotification("VOICE_COMMAND", "VOICE_CALENDAR_REFRESH")
				}, signal);
			case "ABOUT_TOMORROW": {
				const action = Date.now() - this.weatherTopic?.at < 60_000 ? this.weatherTopic.action : null;
				if (!action && (Date.now() - this.calendarTopic < 60_000 || this.mirrorScreen === "calendar")) return this.readCalendar("tomorrow", signal);
				return this.speakWeather(action ?? "WEATHER_TOMORROW", true, signal);
			}
			case "WEATHER_NOW":
			case "WEATHER_HIGH":
			case "WEATHER_RAIN":
			case "WEATHER_TOMORROW":
				return this.speakWeather(action, action === "WEATHER_TOMORROW", signal);
			case "SET_TIMER":
				return this.setRestTimer(timerDuration(value), signal);
			case "TIMER_LEFT": {
				const left = Math.ceil((this.timerEndsAt - Date.now()) / 1000);
				return this.reply(left > 0 ? `${durationLabel(left)} left.` : "There’s no rest timer running.", signal);
			}
			case "TIMER_CANCEL": {
				const running = this.timerEndsAt > Date.now();
				this.updateTimer(0);
				return this.reply(running ? "Timer cancelled." : "There’s no rest timer running.", signal);
			}
		}

		const target = this.youtubeTarget();
		const screen = Object.hasOwn(videoActions, action) ? await target.screen() : null;
		if (screen === "youtube-video") {
			const control = videoActions[action];
			const changed = await target.controlYouTube(control, undefined, signal, value);
			if (Object.hasOwn(volumeActions, action)) return this.listenForCommands(volumeReply(action, changed), signal);
			if (control === "play") return this.listenForCommands(changed ? "Playing." : "I couldn’t verify playback.", signal);
			return this.listenForCommands(changed ? (control === "pause" ? "Paused." : "") : "The video controls are unavailable.", signal);
		}
		if (Object.hasOwn(volumeActions, action)) {
			if (screen === "youtube-results") return this.listenForResult(signal, "Choose a video first, then adjust the volume.");
			if (this.mirrorScreen !== "workout" || youtubePanel.opened) return this.listenForCommands("Open a video first, or say speaker volume up to turn up the mirror.", signal);
			const state = await this.requestWorkoutVolume(action, value, signal);
			return this.listenForCommands(volumeReply(action, state), signal);
		}
		if (action === "PLAY_MEDIA") {
			if (this.mirrorScreen === "workout" || youtubePanel.opened) {
				this.sendSocketNotification("VOICE_COMMAND", "START_VIDEO");
				return;
			}
			return this.runCommand("OPEN_YOUTUBE", signal);
		}
		if (!signal.aborted) this.sendSocketNotification("VOICE_COMMAND", command);
	},

	closeYouTubePanel () {
		if (youtubePanel.opened) this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_PANEL");
	},

	youtubeTarget () {
		return youtubePanel.opened && youtubePanel.available ? youtubePanel : publicBrowser;
	},

	async openYouTube (query, signal) {
		if (!youtubePanel.available) {
			if (this.mirrorScreen === "workout") this.sendSocketNotification("VOICE_COMMAND", "STOP_WORKOUT");
			await (query ? publicBrowser.open(query) : publicBrowser.open());
			return publicBrowser;
		}
		await publicBrowser.close();
		if (signal.aborted) return null;
		this.sendSocketNotification("VOICE_COMMAND", {
			action: "OPEN_YOUTUBE_PANEL",
			value: { action: query ? "search" : "home", query }
		});
		return youtubePanel;
	},

	async ask (prompt, answer, signal, retry, commands = false, mode = commands && !answer ? "C" : "F") {
		if (signal.aborted) return;
		this.dialogue = { prompt, answer, retry, commands, mode, ready: !this.recognizer };
		if (!prompt) {
			this.showFeedback("followup", "Listening…");
			return this.resumeRecognizer(this.recognizer, mode);
		}
		await this.reply(prompt, signal, true);
	},

	listenForCommands (message, signal, answer, retry, mode) {
		if (message && !signal.aborted) this.lastReply = message;
		return this.ask(message, answer, signal, retry, true, mode);
	},

	async showCalendarView (view, requestedDate, signal) {
		const relativeWeek = view === "week" && normalizeSpeech(requestedDate ?? "").match(/^(this|next|last) week$/)?.[1];
		const date = resolveCalendarDay(relativeWeek ? "today" : requestedDate || "today");
		if (!date) {
			return this.ask("Which date? Say a weekday, or a date like December third.",
				(answer, nextSignal) => this.showCalendarView(view, answer, nextSignal), signal);
		}
		if (relativeWeek === "next") date.add(1, "week");
		if (relativeWeek === "last") date.subtract(1, "week");

		await publicBrowser.close();
		if (signal.aborted) return;
		this.weatherTopic = null;
		this.calendarTopic = Date.now();
		this.sendSocketNotification("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view, date: date.format("YYYY-MM-DD") } });
		const period = view === "day" ? date.format("dddd, MMMM D") : `the week of ${date.day(0).format("MMMM D")}`;
		return this.listenForCalendar(`Showing ${period}.`, signal);
	},

	readCalendar (day, signal) {
		this.weatherTopic = null;
		this.calendarTopic = Date.now();
		return this.listenForCalendar(calendarAnswer(this.calendarEvents, day), signal);
	},

	listenForCalendar (message, signal) {
		return this.listenForCommands(message, signal, (answer, nextSignal) => {
			const view = normalizeSpeech(answer);
			if (view === "day" || view === "week") return this.showCalendarView(view, undefined, nextSignal);
			const day = calendarDayRequest(answer);
			if (day) return this.readCalendar(day, nextSignal);
			return this.listenForCalendar("Say a date, ask what’s next, or say day view or week view.", nextSignal);
		}, undefined, "C");
	},

	requestWorkoutVolume (action, value, signal) {
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
		if (deadline.aborted) return null;
		const requestId = randomUUID();
		return new Promise((resolve) => {
			const finish = (state) => {
				if (this.workoutVolumeRequest?.requestId === requestId) this.workoutVolumeRequest = null;
				deadline.removeEventListener("abort", abort);
				resolve(state);
			};
			const abort = () => finish(null);
			deadline.addEventListener("abort", abort, { once: true });
			this.workoutVolumeRequest = { requestId, finish };
			this.sendSocketNotification("VOICE_COMMAND", { action, value: { requestId, value } });
		});
	},

	async changeSpeakerVolume (up, signal) {
		const output = "@DEFAULT_AUDIO_SINK@";
		const env = { ...process.env, LC_ALL: "C" };
		env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
		const wpctl = (args) => new Promise((resolve, reject) => {
			execFile("wpctl", args, { timeout: 2000, signal, env }, (error, stdout) => error ? reject(error) : resolve(stdout));
		});
		const read = async () => {
			const reply = await wpctl(["get-volume", output]);
			const level = reply.match(/^Volume:\s+(\d+(?:\.\d+)?)(?:\s+(\[MUTED\]))?\s*$/);
			if (!level) throw new Error("Unexpected output volume");
			return { volume: Math.round(Number(level[1]) * 100), muted: Boolean(level[2]) };
		};
		try {
			const before = await read();
			if (up && before.volume >= 100) return this.listenForCommands("The speaker is at full volume.", signal);
			await wpctl(["set-volume", output, up ? "5%+" : "5%-", "--limit", "1.0"]);
			const { volume, muted } = await read();
			return this.listenForCommands(`Speaker volume ${volume} percent${muted ? ", muted" : ""}.`, signal);
		} catch {
			return this.listenForCommands("I couldn’t read the mirror’s speaker volume.", signal);
		}
	},

	async reply (message, signal, followup = false) {
		if (signal.aborted) return;
		if (!followup && message) this.lastReply = message;
		this.showFeedback(followup ? "followup" : "reply", message || "Listening…");
		if (!message) return;
		const turn = followup ? this.dialogue : undefined;
		try {
			await this.speakWithMicGuard(message, signal, turn);
		} catch (error) {
			if (signal.aborted) return;
			Log.warn(`Voice reply audio failed: ${error.message}`);
			if (turn?.ready === false) {
				await this.audioQueue;
				if (!signal.aborted && turn === this.dialogue && !turn.ready && !this.restartRecognizer && !this.playingAudio) {
					await this.resumeRecognizer(this.recognizer, turn.mode);
				}
			}
		}
	},

	async speakHelp (more, signal) {
		const target = this.youtubeTarget();
		const screen = await target.screen() ?? this.mirrorScreen ?? "home";
		const visible = screen === "youtube-results" ? (await target.results())?.count : 0;
		const actions = screenHelp[screen].filter((action) => {
			if (calendarEditActions.has(action)) return calendarEditingConfigured();
			if (action === "PLAY_YOUTUBE_RESULT") return visible > 0;
			return action !== "BACK_TO_RESULTS" || Boolean(this.youtubeQuery);
		});
		const offset = more && this.helpScreen === screen ? this.helpOffset : 0;
		const examples = actions.slice(offset, offset + 3).map((action) => helpExample(action, Math.min(visible, 2)));
		this.helpScreen = screen;
		this.helpOffset = examples.length ? offset + examples.length : 0;
		const message = examples.length ? `Try “${examples.join("”, or “")}”.` : "That’s all for this screen.";
		return this.listenForCommands(message, signal);
	},

	promptGoogle (signal, prompt = "What should I type?") {
		return this.listenForCommands(prompt, signal,
			(answer, nextSignal) => this.typeText(correctedText(answer), nextSignal),
			(nextSignal) => this.promptGoogle(nextSignal));
	},

	async typeText (value, signal) {
		const target = youtubePanel.opened ? youtubePanel : publicBrowser;
		if (!value) return this.ask("Say what to type.", (text, nextSignal) => this.typeText(text, nextSignal), signal);
		if (!await target.typeText(value, signal)) {
			if (!signal.aborted && target === publicBrowser && await target.screen() === "google") {
				return this.promptGoogle(signal, "I couldn’t type in the Google search box. Say the search again.");
			}
			if (!signal.aborted) this.showFeedback("type-unavailable", "Open a page or focus a text field, then try again.");
		} else if (target === publicBrowser && await publicBrowser.screen() === "google") {
			this.showFeedback("query", value);
			return this.promptGoogle(signal, "Ready to search.");
		}
	},

	async searchGoogle (query, signal) {
		if (signal.aborted) return;
		if (!query) {
			await publicBrowser.openGoogle();
			return this.promptGoogle(signal);
		}
		await publicBrowser.openGoogle(query);
		if (signal.aborted) return;
		this.googleQuery = this.lastSearch = query;
		this.showFeedback("query", query);
		return this.listenForGoogle("Searching Google.", signal);
	},

	listenForGoogle (prompt, signal) {
		return this.listenForCommands(prompt, signal, (answer, nextSignal) => {
			const query = correctedText(answer);
			return query && query !== answer ? this.searchGoogle(query, nextSignal) : this.typeText(query, nextSignal);
		}, (nextSignal) => this.promptGoogle(nextSignal));
	},

	async searchCurrent (query, signal) {
		const target = this.youtubeTarget();
		if (!query) {
			const field = await target.submitSearchField(signal);
			if (signal.aborted) return;
			if (field) return field.google ? this.searchGoogle(field.query, signal) : this.searchYouTube(field.query, signal);
			const google = await target.screen() === "google";
			return this.listenForCommands("What should I search for?", signal,
				(text, nextSignal) => google ? this.searchGoogle(correctedText(text), nextSignal) : this.searchYouTube(correctedText(text), nextSignal));
		}
		if (await target.screen() === "google") return this.searchGoogle(query, signal);
		return this.searchYouTube(query, signal);
	},

	promptSearch (signal) {
		return this.listenForCommands("What should I search for?", signal,
			(answer, nextSignal) => this.searchYouTube(correctedText(answer), nextSignal));
	},

	async searchYouTube (query, signal) {
		if (signal.aborted) return;
		if (!query) return this.promptSearch(signal);
		this.youtubeQuery = this.lastSearch = query;
		const target = await this.openYouTube(query, signal);
		if (!target || signal.aborted) return;
		this.showFeedback("query", query);
		const results = await target.waitForResults(query, signal);
		if (signal.aborted) return;
		if (!results?.count) {
			if (await target.screen() === "youtube-results") return this.listenForResult(signal, "No numbered videos are visible yet. Say scroll down or search for another title.");
			return this.listenForCommands("I couldn’t open the results. Say another search.", signal, (text, nextSignal) => this.searchYouTube(correctedText(text), nextSignal));
		}
		return this.listenForResult(signal, RESULT_HINT);
	},

	listenForResult (signal, prompt) {
		return this.listenForCommands(prompt, signal, (answer, nextSignal) => {
			const corrected = correctedText(answer);
			return this.selectYouTube(choiceNumber(corrected) ?? corrected, nextSignal);
		}, (nextSignal) => this.promptSearch(nextSignal));
	},

	async selectYouTube (choice, signal) {
		const target = this.youtubeTarget();
		const result = await target.results("select", choice, signal);
		if (signal.aborted) return;
		if (!result) return this.listenForCommands("Open YouTube search results first.", signal);
		if (result.id) {
			const playing = await target.controlYouTube("play", result.id, signal);
			return this.listenForCommands(playing ? "Playing." : "I couldn’t verify playback.", signal);
		}
		if (result.changed) return this.listenForResult(signal, "The results moved. Say a number you see now.");
		if (result.matches.length) {
			return this.listenForResult(signal, `Which one? Say number ${result.matches.map(({ number }) => number).join(" or ")}.`);
		}
		if (typeof choice === "number") return this.listenForResult(signal, `Number ${choice} isn’t visible. Say a number you see or scroll down.`);
		return this.listenForResult(signal, "I couldn’t find that on screen. Say a number or scroll down.");
	},

	async skipYouTubeAd (signal) {
		const target = this.youtubeTarget();
		const screen = await target.screen();
		if (signal.aborted) return;
		if (screen === "youtube-results") return this.listenForResult(signal, "Choose a video first.");
		if (screen !== "youtube-video") return this.listenForCommands("Play a video in the YouTube panel first.", signal);
		const result = await target.skipAd(signal);
		const message = new Map([
			["skipped", "Ad skipped."],
			["no-ad", "There’s no ad playing."],
			["not-skippable", "YouTube hasn’t offered a Skip button for this ad."]
		]).get(result);
		return this.listenForCommands(message ?? "I couldn’t verify that the ad was skipped.", signal);
	},

	async setYouTubeFullscreen (enabled, signal) {
		const target = this.youtubeTarget();
		const screen = await target.screen();
		if (signal.aborted) return;
		if (screen === "youtube-results") return this.listenForResult(signal, "Choose a video first.");
		if (screen !== "youtube-video") return this.listenForCommands("Play a YouTube video first.", signal);
		const changed = await target.setFullscreen(enabled, signal);
		const message = enabled ? "Full screen. Say exit full screen to go back." : "Exited full screen.";
		return this.listenForCommands(changed ? message : "I couldn’t change YouTube’s full screen state.", signal);
	},

	async scrollYouTubeSidebar (target, direction, signal) {
		const result = await target.scrollSidebar(direction, signal);
		if (result === "scrolled") return this.listenForCommands("", signal);
		if (result === "fullscreen") return this.listenForCommands("Say exit full screen to see the recommendations.", signal);
		if (result === "edge") return this.listenForCommands(direction > 0 ? "End of the recommendations." : "Start of the recommendations.", signal);
		return this.listenForCommands("I couldn’t find YouTube’s recommendations.", signal);
	},

	speakWeather (action, tomorrow, signal) {
		this.weatherTopic = { action, at: Date.now() };
		return this.listenForCommands(weatherAnswer(this.weatherData, action, tomorrow), signal);
	},

	setRestTimer (seconds, signal) {
		if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400) {
			return this.ask("How long should the timer run?", (text, nextSignal) => this.setRestTimer(timerDuration(text), nextSignal), signal);
		}
		this.updateTimer(Date.now() + seconds * 1000);
		return this.reply(`Rest timer set for ${durationLabel(seconds)}.`, signal);
	},

	updateTimer (endsAt) {
		clearTimeout(this.timerTimeout);
		this.timerEndsAt = endsAt;
		this.sendSocketNotification("VOICE_TIMER", endsAt);
		publicBrowser.setTimer(endsAt);
		if (!endsAt) return;
		this.timerTimeout = setTimeout(() => {
			this.updateTimer(0);
			this.showFeedback("reply", "Rest timer finished.");
			this.playTimerChime();
		}, Math.max(0, endsAt - Date.now()));
	},

	playTimerChime () {
		const signal = AbortSignal.timeout(5000);
		this.withMutedAudio(() => playChime(signal), signal).catch((error) => Log.warn(`Timer chime failed: ${error.message}`));
	},

	async beginAssistant () {
		if (this.assistantTurn) return;
		if (!readAssistantSettings()?.enabled) {
			this.showFeedback("assistant-error", "Ollama is off. Run assistant setup to enable it.");
			return;
		}
		const turn = { phase: "listening", controller: new AbortController() };
		this.assistantTurn = turn;
		try {
			await this.setRecognizerMode("Q");
			if (this.assistantTurn === turn && turn.phase === "listening") this.showFeedback("assistant-listening");
		} catch {
			if (this.assistantTurn !== turn) return;
			this.cancelAssistant();
			this.showFeedback("assistant-error", "The microphone couldn’t start listening for a question.");
			await this.resumeRecognizer(this.recognizer);
		}
	},

	async answerAssistant (question) {
		const turn = this.assistantTurn;
		if (turn?.phase !== "listening") return;
		if (matchCommand(question) === "CANCEL") {
			this.cancelAssistant();
			return this.reply("Cancelled.", new AbortController().signal);
		}
		const settings = readAssistantSettings();
		if (!settings?.enabled) {
			this.cancelAssistant();
			this.showFeedback("assistant-error", "Ollama is off.");
			return;
		}
		const { signal } = turn.controller;
		turn.phase = "answering";
		this.showFeedback("assistant-thinking", question);
		try {
			const answer = await askAssistant(question, settings, signal);
			if (signal.aborted) return;
			if (!answer) {
				this.showFeedback("assistant-error", "Ollama didn’t respond. Is Dylan’s PC awake?");
				return;
			}

			try {
				await this.playAssistantReply(answer, signal);
			} catch {
				if (!signal.aborted) this.showFeedback("assistant-silent", answer);
			}
		} finally {
			if (this.assistantTurn === turn) this.assistantTurn = null;
		}
	},

	cancelAssistant () {
		this.assistantTurn?.controller.abort();
		this.assistantTurn = null;
	},

	async playAssistantReply (answer, signal) {
		if (signal.aborted) return;
		this.showFeedback("assistant-reply", answer);
		return this.speakWithMicGuard(answer, signal);
	},

	async speakWithMicGuard (message, signal, turn) {
		if (!this.recognizer || signal.aborted || this.stopping) return;
		const started = performance.now();
		this.traceVoice("reply-prepare");
		return speakReply(message, signal, (play) => {
			this.traceVoice("reply-prepared", { ms: elapsedMs(started) });
			return this.withMutedAudio(play, signal, turn);
		});
	},

	withMutedAudio (play, signal, promptedTurn) {
		const queued = performance.now();
		const playback = (this.audioQueue ?? Promise.resolve()).then(async () => {
			const recognizer = this.recognizer;
			if (!recognizer || signal.aborted || this.stopping) return;
			this.playingAudio = true;
			try {
				await this.setRecognizerMode("M", recognizer);
				if (!signal.aborted) {
					const started = performance.now();
					this.traceVoice("playback-start", { queueAndMuteMs: elapsedMs(queued) });
					try {
						await play();
					} finally {
						this.traceVoice("playback-end", { ms: elapsedMs(started) });
					}
				}
			} finally {
				// Drop pending input while speaker audio drains.
				await delay(AUDIO_DRAIN_MS);
				this.playingAudio = false;
				const turn = this.dialogue;
				const ready = turn && (turn.ready !== false || (turn === promptedTurn && !signal.aborted));
				const nextMode = ready ? turn.mode : this.assistantTurn?.phase === "listening" ? "Q" : "R";
				await this.resumeRecognizer(recognizer, nextMode);
			}
		});
		this.audioQueue = playback.catch(() => {});
		return playback;
	},

	async resumeRecognizer (recognizer, mode = "R") {
		if (this.stopping || !recognizer || this.recognizer !== recognizer) return;
		const turn = mode === "F" || mode === "C" ? this.dialogue : null;
		const started = performance.now();
		try {
			await this.setRecognizerMode(mode, recognizer);
			this.traceVoice("microphone-resumed", { mode, ms: elapsedMs(started) });
			if (turn && turn === this.dialogue && this.recognizer === recognizer) {
				turn.ready = true;
				this.showFeedback("ready", turn.prompt);
			}
		} catch (error) {
			Log.warn(`Voice commands could not resume the microphone: ${error.message}`);
			if (this.recognizer !== recognizer || this.stopping) return;
			this.restartRecognizer = true;
			recognizer.kill();
		}
	},

	async setRecognizerMode (mode, recognizer = this.recognizer) {
		if (!recognizer?.stdin.writable) throw new Error("The microphone listener is not running");
		const acknowledged = once(recognizer, `voice-mode:${mode}`, { signal: AbortSignal.timeout(2000) });
		recognizer.stdin.write(mode);
		await acknowledged;
	},

	runSystemCommand (command) {
		if (process.platform !== "linux" || this.systemCommandInProgress) return;
		if (command === "REBOOT_PI") {
			this.runSystemTool("systemctl", ["--no-ask-password", "reboot"], "reboot the Pi");
			return;
		}
		if (command !== "RESTART_MIRROR") return;
		if (/^\d+$/.test(process.env.pm_id ?? "")) {
			this.runSystemTool("pm2", ["restart", process.env.pm_id], "restart MagicMirror");
		} else if (process.versions.electron) {
			const { app } = require("electron");
			app.relaunch();
			this.systemCommandInProgress = true;
			app.quit();
		} else {
			Log.warn("Voice commands can restart MagicMirror when launched with Electron or PM2.");
		}
	},

	runSystemTool (executable, args, action) {
		this.systemCommandInProgress = true;
		execFile(executable, args, { timeout: 10_000 }, (error) => {
			this.systemCommandInProgress = false;
			if (error) Log.warn(`Voice commands could not ${action}: ${error.message}`);
		});
	},

	setListening (listening) {
		if (this.listening === listening) return;
		this.listening = listening;
		if (!this.stopping) {
			if (listening) this.startDisplayIdle();
			this.setDisplayInhibited("voice-unavailable", !listening);
			this.sendSocketNotification("VOICE_LISTENING", listening);
			if (!listening) this.showFeedback("clear");
		}
	},

	startDisplayIdle () {
		const settings = displaySettings(process.env, process.platform);
		if (this.displayIdle || !settings) return;
		const monitor = new AbortController();
		this.displayMonitor = monitor;
		const refreshMedia = () => this.refreshDisplayMedia(settings.env, monitor.signal);
		this.motionWake = createMotionWake({
			camera: process.env.MM_DISPLAY_MOTION_CAMERA,
			wake: () => this.noteDisplayActivity(),
			warn: (message) => Log.warn(message)
		});
		this.displayIdle = new DisplayIdle({
			...settings,
			restoreRotation: this.restoreDisplayRotation,
			beforeStandby: refreshMedia,
			onState: (asleep) => {
				if (asleep) this.motionWake.start();
				else this.motionWake.stop();
				Log.info(asleep ? "Mirror display in standby." : "Mirror display awake.");
			},
			onError: (error) => Log.warn(`Mirror display power: ${error.message}`)
		});
		for (const source of this.displayInhibitors ?? []) this.displayIdle.setInhibited(source, true);
		youtubePanel.onDisplayActivity = () => this.noteDisplayActivity();
		this.displayIdle.start();
		this.displayMediaPoll = setInterval(refreshMedia, DISPLAY_MEDIA_POLL_MS).unref();
		refreshMedia();
	},

	noteDisplayActivity () {
		this.motionWake?.stop();
		return this.displayIdle?.activity();
	},

	setDisplayInhibited (source, active) {
		this.displayInhibitors ??= new Set();
		if (this.displayInhibitors.has(source) === active) return;
		if (active) {
			this.displayInhibitors.add(source);
			this.motionWake?.stop();
		} else {
			this.displayInhibitors.delete(source);
		}
		this.displayIdle?.setInhibited(source, active);
	},

	refreshDisplayMedia (env, signal) {
		if (signal.aborted) return false;
		this.displayVideoCheck ??= Promise.allSettled([
			youtubePanel.isPlaying(), publicBrowser.displayState()
		]).then(([embedded, browser]) => {
			if (signal.aborted) return false;
			if (embedded.status === "fulfilled") this.setDisplayInhibited("embedded-youtube", embedded.value === true);
			if (browser.status === "fulfilled") {
				this.setDisplayInhibited("chromium-video", browser.value?.playing === true);
				if (browser.value?.interacted) this.noteDisplayActivity();
			}
			return embedded.status === "fulfilled" && browser.status === "fulfilled";
		}).finally(() => { this.displayVideoCheck = null; });
		this.displayCallCheck ??= readBrowserCall(env, signal).then((active) => {
			if (signal.aborted) return false;
			this.setDisplayInhibited("dot-call", active);
			this.setDisplayInhibited("call-status-unavailable", false);
			return true;
		}, () => {
			if (signal.aborted) return false;
			if (!this.displayInhibitors?.has("call-status-unavailable")) {
				Log.warn("Mirror display standby is waiting for the Pi’s PipeWire call status. Check that pw-dump can run as the mirror user.");
			}
			this.setDisplayInhibited("call-status-unavailable", true);
			return false;
		}).finally(() => { this.displayCallCheck = null; });
		return Promise.all([this.displayVideoCheck, this.displayCallCheck]).then(([videoReady, callReady]) => videoReady && callReady);
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "GET_VOICE_STATUS") {
			this.sendSocketNotification("VOICE_LISTENING", this.listening);
			if (this.timerEndsAt > Date.now()) this.sendSocketNotification("VOICE_TIMER", this.timerEndsAt);
		} else if (notification === "VOICE_SCREEN" && ["calendar", "workout"].includes(payload)) {
			this.mirrorScreen = payload;
			if (payload === "calendar") {
				this.weatherTopic = null;
				this.traceVoice("calendar-screen", { state: "open" });
			}
		} else if (notification === "VOICE_SCREEN_CLOSED" && this.mirrorScreen === payload) {
			this.mirrorScreen = null;
			if (payload === "calendar") this.traceVoice("calendar-screen", { state: "closed" });
		} else if (notification === "VOICE_CALENDAR_DATA") {
			this.calendarEvents = normalizeEvents(payload);
		} else if (notification === "WORKOUT_VOLUME_REPORT" && this.workoutVolumeRequest?.requestId === payload?.requestId) {
			this.workoutVolumeRequest?.finish(payload);
		} else if (notification === "DISPLAY_ACTIVITY") {
			this.noteDisplayActivity();
		} else if (notification === "DISPLAY_INHIBITOR" && rendererDisplayInhibitors.has(payload?.name) && typeof payload.active === "boolean") {
			this.setDisplayInhibited(payload.name, payload.active);
		} else if (notification === "WORKOUT_TIMER_CHIME") {
			this.playTimerChime();
		} else if (notification === "VOICE_WEATHER_DATA" && payload) {
			this.weatherData ??= {};
			const type = payload.type === "current" ? "current" : ["forecast", "daily"].includes(payload.type) ? "forecast" : null;
			if (type) this.weatherData[type] = { ...payload, receivedAt: Date.now() };
		}
	},

	stop () {
		this.stopping = true;
		this.pendingCommand?.abort();
		this.dialogue = null;
		this.cancelAssistant();
		clearTimeout(this.retryTimer);
		clearTimeout(this.timerTimeout);
		clearInterval(this.displayMediaPoll);
		this.displayMonitor?.abort();
		this.motionWake?.stop();
		youtubePanel.onDisplayActivity = null;
		const displayStopped = this.displayIdle?.stop();
		publicBrowser.setTimer(0);
		const browserClosed = publicBrowser.close();
		if (!this.recognizer) return Promise.all([browserClosed, displayStopped]);
		const recognizerStopped = new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
		return Promise.all([browserClosed, recognizerStopped, displayStopped]);
	}
});
