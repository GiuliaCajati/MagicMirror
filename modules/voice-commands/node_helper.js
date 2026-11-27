const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { commandGrammar, interpretUtterance, wakePhrases } = require("./command-matcher.js");
const { askOllama, searchYouTube } = require("./voice-services.js");
const { readAssistantSettings } = require("./assistant-settings.js");
const { askAssistant, speakReply } = require("./assistant-service.js");
const { publicYouTube: publicBrowser } = require("../workout/youtube-browser.js");
const { youtubePanel } = require("../workout/youtube-panel.js");

const dataDir = join(__dirname, ".voice-data");
const python = join(dataDir, ".venv", "bin", "python");
const model = join(dataDir, "model");
const dictation = join(dataDir, "dictation-model");
const RECORDER_FAILURE = 75;
const RETRY_DELAY = 10_000;
const AUDIO_DRAIN_MS = 350;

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
		if (["search", "type", "command"].includes(utterance.awaiting)) this.showFeedback(utterance.awaiting);
		else if (utterance.dictation) this.showFeedback("heard", utterance.dictation);
		else if (this.feedbackState === "listening") this.showFeedback("clear");
		await this.handleUtterance(utterance);
	},

	showFeedback (state, text = "") {
		this.sendSocketNotification("VOICE_FEEDBACK", { state, text });
		if (!state.endsWith("listening") || this.feedbackState !== state) {
			publicBrowser.showVoiceStatus(state).catch(() => {});
		}
		this.feedbackState = state;
	},

	async handleUtterance (utterance) {
		const { command: localCommand, request } = interpretUtterance(utterance);
		const { MM_OLLAMA_URL, MM_OLLAMA_MODEL, MM_YOUTUBE_API_KEY } = process.env;
		const fallback = !localCommand && request && MM_OLLAMA_URL && MM_OLLAMA_MODEL && readAssistantSettings()?.enabled !== false;
		if (!localCommand && !fallback) return;

		this.pendingCommand?.abort();
		if (localCommand === "PHONE_A_FRIEND") {
			await this.beginAssistant();
			return;
		}
		if (localCommand === "RESTART_MIRROR" || localCommand === "REBOOT_PI") {
			this.runSystemCommand(localCommand);
			return;
		}
		this.pendingCommand = new AbortController();
		const { signal } = this.pendingCommand;
		const command = localCommand ?? await askOllama(request, MM_OLLAMA_URL, MM_OLLAMA_MODEL, signal);
		if (!command || signal.aborted) return;

		const action = typeof command === "string" ? command : command.action;
		switch (action) {
			case "CLOSE_ALL_WINDOWS":
				this.sendSocketNotification("VOICE_COMMAND", "STOP_WORKOUT");
				this.sendSocketNotification("VOICE_COMMAND", "CLOSE_CALENDAR");
				return publicBrowser.close();
			case "CLOSE_BROWSER":
			case "CLOSE_YOUTUBE":
				this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
				if (youtubePanel.available) {
					this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_PANEL");
					if (action === "CLOSE_YOUTUBE") return;
				}
				return publicBrowser.close();
			case "OPEN_GOOGLE":
			case "SEARCH_GOOGLE":
				if (youtubePanel.opened) this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_PANEL");
				return action === "OPEN_GOOGLE" ? publicBrowser.openGoogle() : publicBrowser.openGoogle(command.value);
			case "OPEN_CHATGPT":
				if (youtubePanel.opened) this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_PANEL");
				return publicBrowser.openChatGPT();
			case "SEARCH_CURRENT_SITE":
				if (!youtubePanel.available) return publicBrowser.searchCurrent(command.value);
				if (!youtubePanel.opened && await publicBrowser.searchGoogleIfActive(command.value)) return;
				return this.openYouTubePanel("search", command.value, signal);
			case "TYPE_TEXT": {
				const target = youtubePanel.opened ? youtubePanel : publicBrowser;
				const typed = await target.typeText(command.value, signal);
				if (!typed && !signal.aborted) this.showFeedback("type-unavailable", "Open a page or focus a text field, then try again.");
				return;
			}
			case "PLAY_MEDIA":
				return youtubePanel.available ? this.openYouTubePanel("play", undefined, signal) : publicBrowser.play();
			case "PLAY_YOUTUBE":
				return this.openYouTube(command.value, signal);
		}
		if (action === "OPEN_YOUTUBE" || action === "SEARCH_YOUTUBE" || action === "SHOW_YOUTUBE_RESULTS") {
			this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
			const query = command.value;
			if (action === "SHOW_YOUTUBE_RESULTS" && MM_YOUTUBE_API_KEY) {
				const results = await searchYouTube(query, MM_YOUTUBE_API_KEY, signal);
				if (signal.aborted) return;
				if (results.length > 0) {
					await publicBrowser.close();
					if (signal.aborted) return;
					this.sendSocketNotification("VOICE_COMMAND", { action: "YOUTUBE_RESULTS", value: results });
					return;
				}
			}
			await this.openYouTube(query, signal);
			return;
		}
		this.sendSocketNotification("VOICE_COMMAND", command);
	},

	openYouTube (query, signal) {
		if (!youtubePanel.available) return publicBrowser.open(query);
		return this.openYouTubePanel(query ? "search" : "home", query, signal);
	},

	async openYouTubePanel (action, query, signal) {
		if (signal.aborted) return;
		await publicBrowser.close();
		if (signal.aborted) return;
		this.sendSocketNotification("VOICE_COMMAND", { action: "OPEN_YOUTUBE_PANEL", value: { action, query } });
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
		const recognizer = this.recognizer;
		try {
			await this.setRecognizerMode("M", recognizer);
			if (signal.aborted) return;
			this.showFeedback("assistant-reply", answer);
			await speakReply(answer, signal);
		} finally {
			// Keep discarding mic frames while any queued speaker audio drains.
			await delay(AUDIO_DRAIN_MS);
			await this.resumeRecognizer(recognizer);
		}
	},

	async resumeRecognizer (recognizer) {
		if (this.stopping || !recognizer || this.recognizer !== recognizer) return;
		try {
			await this.setRecognizerMode("R", recognizer);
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

	socketNotificationReceived (notification) {
		if (notification === "GET_VOICE_STATUS") {
			this.sendSocketNotification("VOICE_LISTENING", this.listening);
		}
	},

	stop () {
		this.stopping = true;
		this.pendingCommand?.abort();
		this.cancelAssistant();
		clearTimeout(this.retryTimer);
		const browserClosed = publicBrowser.close();
		if (!this.recognizer) return browserClosed;
		const recognizerStopped = new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
		return Promise.all([browserClosed, recognizerStopped]);
	}
});
