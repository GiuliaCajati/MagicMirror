const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { commandGrammar, interpretUtterance, wakePhrases } = require("./command-matcher.js");
const { askOllama, searchYouTube, youtubePage } = require("./voice-services.js");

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
			const utterance = JSON.parse(line);
			if (utterance.listening) this.setListening(true);
			else this.handleUtterance(utterance).catch((error) => Log.warn(`Voice command failed: ${error.message}`));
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

	async handleUtterance (utterance) {
		const { command: localCommand, request } = interpretUtterance(utterance);
		const { MM_OLLAMA_URL, MM_OLLAMA_MODEL, MM_YOUTUBE_API_KEY } = process.env;
		if (!localCommand && !(request && MM_OLLAMA_URL && MM_OLLAMA_MODEL)) return;

		this.pendingCommand?.abort();
		this.pendingCommand = new AbortController();
		const { signal } = this.pendingCommand;
		const command = localCommand ?? await askOllama(request, MM_OLLAMA_URL, MM_OLLAMA_MODEL, signal);
		if (!command || signal.aborted) return;

		if (command === "OPEN_YOUTUBE" || command.action === "SEARCH_YOUTUBE") {
			this.sendSocketNotification("VOICE_COMMAND", "CLOSE_YOUTUBE_RESULTS");
			const query = command.value;
			if (query && MM_YOUTUBE_API_KEY) {
				const results = await searchYouTube(query, MM_YOUTUBE_API_KEY, signal);
				if (signal.aborted) return;
				if (results.length > 0) {
					this.sendSocketNotification("VOICE_COMMAND", { action: "YOUTUBE_RESULTS", value: results });
					return;
				}
			}
			this.openYouTubePage(query);
			return;
		}
		this.sendSocketNotification("VOICE_COMMAND", command);
	},

	openYouTubePage (query) {
		const opener = spawn("xdg-open", [youtubePage(query).href], { detached: true, stdio: "ignore" });
		opener.once("error", () => Log.warn("Could not open YouTube. Check that xdg-open is installed."));
		opener.once("exit", (code) => {
			if (code !== 0) Log.warn("Could not open YouTube. Check the desktop session and default browser.");
		});
		opener.unref();
	},

	setListening (listening) {
		if (this.listening === listening) return;
		this.listening = listening;
		if (!this.stopping) this.sendSocketNotification("VOICE_LISTENING", listening);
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
		if (!this.recognizer) return;
		return new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
	}
});
