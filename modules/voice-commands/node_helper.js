const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { choiceNumber, commandGrammar, helpExample, interpretUtterance, matchCommand, normalizeSpeech, wakePhrases } = require("./command-matcher.js");
const { askOllama, searchYouTube } = require("./voice-services.js");
const { readAssistantSettings } = require("./assistant-settings.js");
const { askAssistant, playChime, speakReply } = require("./assistant-service.js");
const { publicYouTube: publicBrowser } = require("../workout/youtube-browser.js");
const { youtubePanel } = require("../workout/youtube-panel.js");
const { normalizeEvents } = require("../calendar-panel/calendar-utils.js");
const { calendarAnswer, calendarEditingConfigured, editEvent } = require("../calendar-panel/calendar-voice.js");
const { durationLabel, timerDuration, weatherAnswer } = require("./mirror-answers.js");


const dataDir = join(__dirname, ".voice-data");
const python = join(dataDir, ".venv", "bin", "python");
const model = join(dataDir, "model");
const dictation = join(dataDir, "dictation-model");
const RECORDER_FAILURE = 75;
const RETRY_DELAY = 10_000;
const AUDIO_DRAIN_MS = 350;
const RESULT_HINT = "Say a number, part of a title, or scroll down.";
const resultActions = ["SCROLL_DOWN", "SCROLL_UP", "CLOSE_YOUTUBE", "CLOSE_BROWSER", "SEARCH_CURRENT_SITE", "SEARCH_YOUTUBE"];
const videoActions = {
	START_VIDEO: "play", PLAY_MEDIA: "play", RESUME_WORKOUT: "play", PAUSE_WORKOUT: "pause",
	WORKOUT_VOLUME_UP: "volume-up", WORKOUT_VOLUME_DOWN: "volume-down", REWIND_WORKOUT: "rewind", ADVANCE_WORKOUT: "advance"
};
const screenHelp = {
	home: ["OPEN_CALENDAR", "WEATHER_NOW", "OPEN_YOUTUBE", "OPEN_GOOGLE", "START_WORKOUT", "SET_TIMER"],
	calendar: ["CALENDAR_NEXT", "CALENDAR_TOMORROW", "CLOSE_CALENDAR", "ADD_EVENT", "REMOVE_EVENT"],
	workout: ["PAUSE_WORKOUT", "RESUME_WORKOUT", "SET_TIMER", "TIMER_LEFT", "TIMER_CANCEL", "STOP_WORKOUT"],
	google: ["TYPE_TEXT", "SEARCH_CURRENT_SITE", "CLOSE_BROWSER"],
	chatgpt: ["TYPE_TEXT", "CLOSE_BROWSER"],
	youtube: ["SEARCH_YOUTUBE", "CLOSE_YOUTUBE", "CLOSE_BROWSER"],
	"youtube-results": ["PLAY_YOUTUBE_RESULT", "SCROLL_DOWN", "SCROLL_UP", "SEARCH_YOUTUBE", "CLOSE_YOUTUBE", "CLOSE_BROWSER"],
	"youtube-video": ["PAUSE_WORKOUT", "RESUME_WORKOUT", "BACK_TO_RESULTS", "WORKOUT_VOLUME_UP", "WORKOUT_VOLUME_DOWN", "CLOSE_YOUTUBE"]
};

module.exports = NodeHelper.create({
	start () {
		this.listening = false;
		this.stopping = false;
		if (process.platform !== "linux") return;
		if (!existsSync(python) || !existsSync(join(model, "am", "final.mdl"))) {
			Log.warn("Voice commands need setup. Run bash modules/voice-commands/setup.sh on the mirror.");
			return;
		}
		this.startRecognizer();
	},

	startRecognizer () {
		const dictationPath = existsSync(join(dictation, "am", "final.mdl")) ? dictation : model;
		if (dictationPath === model) Log.info("Run voice-commands/setup.sh to install the larger YouTube dictation model.");
		const recognizerArgs = [join(__dirname, "recognize.py"), model, dictationPath, JSON.stringify(commandGrammar), JSON.stringify(wakePhrases)];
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
		if (this.playingAudio) return;
		if (utterance.followupTimedOut) {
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
			const state = this.assistantTurn?.phase === "listening" ? "assistant-listening" : "listening";
			this.showFeedback(state, utterance.preview);
			return;
		}
		if (utterance.awaiting === "command") this.showFeedback(utterance.awaiting);
		else if (utterance.dictation) this.showFeedback("heard", utterance.dictation);
		else if (this.feedbackState === "listening") this.showFeedback("clear");
		await this.handleUtterance(utterance);
	},

	showFeedback (state, text = "") {
		this.sendSocketNotification("VOICE_FEEDBACK", { state, text });
		if (!state.endsWith("listening") || this.feedbackState !== state) {
			const browserText = ["query", "reply", "followup"].includes(state) ? text : "";
			publicBrowser.showVoiceStatus(state, browserText).catch(() => {});
		}
		this.feedbackState = state;
	},

	async handleUtterance (utterance) {
		const { command, request } = interpretUtterance(utterance);
		const action = command?.action ?? command;
		const turn = this.dialogue;
		if (utterance.dialogueContinuation && !turn) return;
		const answer = turn && utterance.dictation?.trim() && (utterance.dialogueContinuation || !command);
		const { MM_OLLAMA_URL, MM_OLLAMA_MODEL } = process.env;
		if (!action && !answer && !request) return;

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
				if (turn) return await this.ask(turn.prompt || RESULT_HINT, turn.answer, signal, turn.retry);
				if (action === "TRY_AGAIN") {
					const screen = await this.youtubeTarget().screen();
					if (screen === "google") return await this.promptGoogle(signal);
					if (screen?.startsWith("youtube")) return await this.promptSearch(signal);
				}
				return await this.reply(this.lastReply ?? "There’s nothing to repeat.", signal);
			}
			if (answer) return await turn.answer(request ?? answer, signal, command);
			if (!command && (this.youtubeQuery || youtubePanel.opened) && await this.youtubeTarget().screen() === "youtube-results") {
				if (!signal.aborted) return await this.selectYouTube(choiceNumber(request) ?? request, signal);
				return;
			}
			const fallback = !turn && !command && MM_OLLAMA_URL && MM_OLLAMA_MODEL && readAssistantSettings()?.enabled !== false;
			const selected = command ?? (fallback && !signal.aborted && await askOllama(request, MM_OLLAMA_URL, MM_OLLAMA_MODEL, signal));
			if (selected && !signal.aborted) await this.runCommand(selected, signal);
		} catch (error) {
			if (signal.aborted) return;
			Log.warn(`Voice command failed: ${error.message}`);
			await this.reply(["ADD_EVENT", "REMOVE_EVENT"].includes(action)
				? "Google Calendar is unavailable." : "I couldn’t complete that. Please try again.", signal);
		}
	},

	async runCommand (command, signal) {
		const action = command.action ?? command;
		const value = command.value;
		switch (action) {
			case "PHONE_A_FRIEND": return this.beginAssistant();
			case "RESTART_MIRROR":
			case "REBOOT_PI": return this.runSystemCommand(action);
			case "HELP":
			case "MORE_HELP": return this.speakHelp(action === "MORE_HELP", signal);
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
			case "SCROLL_DOWN": {
				const results = await this.youtubeTarget().results("scroll", action === "SCROLL_DOWN" ? 1 : -1, signal);
				if (!results) return this.reply("Open YouTube search results first.", signal);
				return this.listenForResult(signal, results.count ? "" : "No numbered videos are visible.");
			}
			case "BACK_TO_RESULTS":
				return this.youtubeQuery ? this.searchYouTube(this.youtubeQuery, signal) : this.promptSearch(signal);
			case "OPEN_CALENDAR":
				this.weatherTopic = null;
				await publicBrowser.close();
				break;
			case "CALENDAR_NEXT":
			case "CALENDAR_TOMORROW":
				this.weatherTopic = null;
				return this.reply(calendarAnswer(this.calendarEvents, action === "CALENDAR_TOMORROW"), signal);
			case "ADD_EVENT":
			case "REMOVE_EVENT":
				return editEvent(action, value, {
					ask: (prompt, answer, activeSignal) => this.ask(prompt, answer, activeSignal),
					reply: (text, activeSignal) => this.reply(text, activeSignal),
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
				if (!action && this.mirrorScreen === "calendar") return this.runCommand("CALENDAR_TOMORROW", signal);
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
		if (videoActions[action] && await target.screen() === "youtube-video") {
			const control = videoActions[action];
			const changed = await target.controlYouTube(control, undefined, signal);
			if (control === "play") return this.reply(changed ? "Playing." : "I couldn’t verify playback.", signal);
			if (!changed) return this.reply("The video controls are unavailable.", signal);
			return;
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

	async ask (prompt, answer, signal, retry) {
		if (signal.aborted) return;
		this.dialogue = { prompt, answer, retry };
		if (!prompt) {
			this.showFeedback("followup", "Listening…");
			return this.resumeRecognizer(this.recognizer, "F");
		}
		await this.reply(prompt, signal, true);
	},

	async reply (message, signal, followup = false) {
		if (signal.aborted) return;
		if (!followup && message) this.lastReply = message;
		this.showFeedback(followup ? "followup" : "reply", message || "Listening…");
		await this.withMutedAudio(() => message && speakReply(message, signal), signal).catch((error) => {
			if (!signal.aborted) Log.warn(`Voice reply audio failed: ${error.message}`);
		});
	},

	async speakHelp (more, signal) {
		const target = this.youtubeTarget();
		const screen = await target.screen() ?? this.mirrorScreen ?? "home";
		const visible = screen === "youtube-results" ? (await target.results())?.count : 0;
		const actions = screenHelp[screen].filter((action) => {
			if (["ADD_EVENT", "REMOVE_EVENT"].includes(action)) return calendarEditingConfigured();
			if (action === "PLAY_YOUTUBE_RESULT") return visible > 0;
			return action !== "BACK_TO_RESULTS" || Boolean(this.youtubeQuery);
		});
		const offset = more && this.helpScreen === screen ? this.helpOffset : 0;
		const examples = actions.slice(offset, offset + 3).map((action) => helpExample(action, Math.min(visible, 2)));
		this.helpScreen = screen;
		this.helpOffset = examples.length ? offset + examples.length : 0;
		const message = examples.length ? `Try “${examples.join("”, or “")}”.` : "That’s all for this screen.";
		return this.ask(message, (answer, nextSignal) => {
			const command = matchCommand(answer);
			if (command === "MORE_HELP" || command === "HELP") return this.speakHelp(command === "MORE_HELP", nextSignal);
			if (command && actions.includes(command.action ?? command)) return this.runCommand(command, nextSignal);
			return this.reply("Say help for examples.", nextSignal);
		}, signal);
	},

	promptGoogle (signal, prompt = "What should I type?") {
		return this.ask(prompt, (answer, nextSignal) => {
			const command = matchCommand(answer);
			if (command?.action === "SEARCH_CURRENT_SITE") return this.searchCurrent(command.value, nextSignal);
			if (command === "CLOSE_BROWSER") return this.runCommand(command, nextSignal);
			return this.typeText(command?.action === "TYPE_TEXT" ? command.value : answer, nextSignal);
		}, signal, (nextSignal) => this.promptGoogle(nextSignal));
	},

	async typeText (value, signal) {
		const target = youtubePanel.opened ? youtubePanel : publicBrowser;
		if (!value) return this.ask("Say what to type.", (text, nextSignal) => this.typeText(text, nextSignal), signal);
		if (!await target.typeText(value, signal)) {
			if (!signal.aborted) this.showFeedback("type-unavailable", "Open a page or focus a text field, then try again.");
		} else if (target === publicBrowser && await publicBrowser.screen() === "google") {
			this.showFeedback("query", value);
			return this.promptGoogle(signal, "Ready to search.");
		}
	},

	async searchGoogle (query, signal) {
		if (signal.aborted) return;
		await publicBrowser.openGoogle(query);
		if (!signal.aborted) this.showFeedback("query", query);
	},

	async searchCurrent (query, signal) {
		const target = this.youtubeTarget();
		if (!query) {
			const field = await target.submitSearchField();
			if (signal.aborted) return;
			if (field) return field.google ? this.searchGoogle(field.query, signal) : this.searchYouTube(field.query, signal);
			return this.ask("What should I search for?", (text, nextSignal) => this.searchCurrent(text, nextSignal), signal);
		}
		if (await target.screen() === "google") return this.searchGoogle(query, signal);
		return this.searchYouTube(query, signal);
	},

	promptSearch (signal) {
		return this.ask("What should I search for?", (answer, nextSignal) => {
			const command = matchCommand(answer);
			const query = ["SEARCH_YOUTUBE", "SEARCH_CURRENT_SITE"].includes(command?.action) ? command.value : answer;
			return query ? this.searchYouTube(query, nextSignal) : this.promptSearch(nextSignal);
		}, signal);
	},

	async searchYouTube (query, signal) {
		if (signal.aborted) return;
		this.youtubeQuery = query;
		const target = await this.openYouTube(query, signal);
		if (!target || signal.aborted) return;
		this.showFeedback("query", query);
		const results = await target.waitForResults(query, signal);
		if (signal.aborted) return;
		if (!results?.count) {
			if (await target.screen() === "youtube-results") return this.listenForResult(signal, "No numbered videos are visible yet. Say scroll down or search for another title.");
			return this.ask("I couldn’t open the results. Say another search.", (text, nextSignal) => this.searchYouTube(text, nextSignal), signal);
		}
		return this.listenForResult(signal, RESULT_HINT);
	},

	listenForResult (signal, prompt) {
		return this.ask(prompt, (answer, nextSignal, command) => {
			if (resultActions.includes(command?.action ?? command)) return this.runCommand(command, nextSignal);
			return this.selectYouTube(command?.action === "PLAY_YOUTUBE_RESULT" || command?.action === "PLAY_YOUTUBE"
				? command.value : choiceNumber(answer) ?? answer, nextSignal);
		}, signal, (nextSignal) => this.promptSearch(nextSignal));
	},

	async selectYouTube (choice, signal) {
		const target = this.youtubeTarget();
		const result = await target.results("select", choice, signal);
		if (signal.aborted) return;
		if (!result) return this.reply("Open YouTube search results first.", signal);
		if (result.id) {
			const playing = await target.controlYouTube("play", result.id, signal);
			return this.reply(playing ? "Playing." : "I couldn’t verify playback.", signal);
		}
		if (result.changed) return this.listenForResult(signal, "The results moved. Say a number you see now.");
		if (result.matches.length) {
			return this.listenForResult(signal, `Which one? Say number ${result.matches.map(({ number }) => number).join(" or ")}.`);
		}
		if (typeof choice === "number") return this.listenForResult(signal, `Number ${choice} isn’t visible. Say a number you see or scroll down.`);
		return this.listenForResult(signal, "I couldn’t find that on screen. Say a number or scroll down.");
	},

	speakWeather (action, tomorrow, signal) {
		this.weatherTopic = { action, at: Date.now() };
		return this.ask(weatherAnswer(this.weatherData, action, tomorrow), (answer, nextSignal) => {
			const command = matchCommand(answer);
			if (command === "ABOUT_TOMORROW" || command === "WEATHER_TOMORROW") return this.runCommand(command, nextSignal);
			return this.reply("Say Hey Magic to start another command.", nextSignal);
		}, signal);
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
			const signal = AbortSignal.timeout(5000);
			this.withMutedAudio(() => playChime(signal), signal).catch((error) => Log.warn(`Rest timer chime failed: ${error.message}`));
		}, Math.max(0, endsAt - Date.now()));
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
		return this.withMutedAudio(() => {
			this.showFeedback("assistant-reply", answer);
			return speakReply(answer, signal);
		}, signal);
	},

	withMutedAudio (play, signal) {
		const playback = (this.audioQueue ?? Promise.resolve()).then(async () => {
			const recognizer = this.recognizer;
			if (!recognizer || signal.aborted || this.stopping) return;
			this.playingAudio = true;
			try {
				await this.setRecognizerMode("M", recognizer);
				if (!signal.aborted) await play();
			} finally {
				// Drop pending input while speaker audio drains.
				await delay(AUDIO_DRAIN_MS);
				this.playingAudio = false;
				const nextMode = this.dialogue ? "F" : this.assistantTurn?.phase === "listening" ? "Q" : "R";
				await this.resumeRecognizer(recognizer, nextMode);
			}
		});
		this.audioQueue = playback.catch(() => {});
		return playback;
	},

	async resumeRecognizer (recognizer, mode = "R") {
		if (this.stopping || !recognizer || this.recognizer !== recognizer) return;
		try {
			await this.setRecognizerMode(mode, recognizer);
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
			this.sendSocketNotification("VOICE_LISTENING", listening);
			if (!listening) this.showFeedback("clear");
		}
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "GET_VOICE_STATUS") {
			this.sendSocketNotification("VOICE_LISTENING", this.listening);
			if (this.timerEndsAt > Date.now()) this.sendSocketNotification("VOICE_TIMER", this.timerEndsAt);
		} else if (notification === "VOICE_SCREEN" && ["calendar", "workout"].includes(payload)) {
			this.mirrorScreen = payload;
			if (payload === "calendar") this.weatherTopic = null;
		} else if (notification === "VOICE_SCREEN_CLOSED" && this.mirrorScreen === payload) {
			this.mirrorScreen = null;
		} else if (notification === "VOICE_CALENDAR_DATA") {
			this.calendarEvents = normalizeEvents(payload);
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
		publicBrowser.setTimer(0);
		const browserClosed = publicBrowser.close();
		if (!this.recognizer) return browserClosed;
		const recognizerStopped = new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
		return Promise.all([browserClosed, recognizerStopped]);
	}
});
