const { execFile, spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { commandGrammar, interpretUtterance, wakePhrases } = require("./command-matcher.js");
const { askOllama, searchYouTube } = require("./voice-services.js");
const { publicYouTube } = require("../workout/youtube-browser.js");

const dataDir = join(__dirname, ".voice-data");
const python = join(dataDir, ".venv", "bin", "python");
const model = join(dataDir, "model");
const dictation = join(dataDir, "dictation-model");
const RECORDER_FAILURE = 75;
const RETRY_DELAY = 10_000;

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
			stdio: ["ignore", "pipe", "pipe"]
		});
		this.recognizer = recognizer;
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
			this.setListening(false);
			if (!this.stopping && code === RECORDER_FAILURE) {
				this.retryTimer = setTimeout(() => this.startRecognizer(), RETRY_DELAY);
			}
		});
	},

	async handleRecognition (utterance) {
		if (utterance.listening) {
			this.setListening(true);
			return;
		}
		if (typeof utterance.preview === "string") {
			this.showFeedback("listening", utterance.preview);
			return;
		}
		if (utterance.awaiting === "search") this.showFeedback("search");
		else if (utterance.awaiting === "command") this.showFeedback("command");
		else if (utterance.dictation) this.showFeedback("heard", utterance.dictation);
		else if (this.feedbackState === "listening") this.showFeedback("clear");
		await this.handleUtterance(utterance);
	},

	showFeedback (state, text = "") {
		this.sendSocketNotification("VOICE_FEEDBACK", { state, text });
		if (state !== "listening" || this.feedbackState !== state) {
			publicYouTube.showVoiceStatus(state).catch(() => {});
		}
		this.feedbackState = state;
	},

	async handleUtterance (utterance) {
		const { command: localCommand, request } = interpretUtterance(utterance);
		const { MM_OLLAMA_URL, MM_OLLAMA_MODEL, MM_YOUTUBE_API_KEY } = process.env;
		if (!localCommand && !(request && MM_OLLAMA_URL && MM_OLLAMA_MODEL)) return;

		this.pendingCommand?.abort();
		if (localCommand === "RESTART_MIRROR" || localCommand === "REBOOT_PI") {
			this.runSystemCommand(localCommand);
			return;
		}
		this.pendingCommand = new AbortController();
		const { signal } = this.pendingCommand;
		const command = localCommand ?? await askOllama(request, MM_OLLAMA_URL, MM_OLLAMA_MODEL, signal);
		if (!command || signal.aborted) return;

		if (command === "CLOSE_YOUTUBE") {
			this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
			await publicYouTube.close();
			return;
		}
		if (command.action === "SEARCH_OPEN_YOUTUBE") {
			await publicYouTube.search(command.value);
			return;
		}
		if (command === "OPEN_YOUTUBE" || command.action === "SEARCH_YOUTUBE") {
			this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
			const query = command.value;
			if (query && MM_YOUTUBE_API_KEY) {
				const results = await searchYouTube(query, MM_YOUTUBE_API_KEY, signal);
				if (signal.aborted) return;
				if (results.length > 0) {
					await publicYouTube.close();
					if (signal.aborted) return;
					this.sendSocketNotification("VOICE_COMMAND", { action: "YOUTUBE_RESULTS", value: results });
					return;
				}
			}
			await publicYouTube.open(query);
			return;
		}
		this.sendSocketNotification("VOICE_COMMAND", command);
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
		clearTimeout(this.retryTimer);
		const browserClosed = publicYouTube.close();
		if (!this.recognizer) return browserClosed;
		const recognizerStopped = new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
		return Promise.all([browserClosed, recognizerStopped]);
	}
});
