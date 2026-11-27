const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const Log = require("logger");
const NodeHelper = require("node_helper");
const { commandGrammar, matchCommand } = require("./command-matcher.js");

const dataDir = join(__dirname, ".voice-data");
const python = join(dataDir, ".venv", "bin", "python");
const model = join(dataDir, "model");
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
		const recognizer = spawn(python, [join(__dirname, "recognize.py"), model, JSON.stringify(commandGrammar)], {
			stdio: ["ignore", "pipe", "pipe"]
		});
		this.recognizer = recognizer;
		const output = createInterface({ input: recognizer.stdout, crlfDelay: Infinity });
		output.on("line", (line) => {
			if (this.stopping) return;
			const { listening, text, result } = JSON.parse(line);
			if (listening) this.setListening(true);
			if (!text) return;
			const command = matchCommand(text, result);
			if (command) this.sendSocketNotification("VOICE_COMMAND", command);
		});
		const errors = createInterface({ input: recognizer.stderr, crlfDelay: Infinity });
		errors.on("line", (line) => Log.warn(`Voice commands: ${line}`));
		recognizer.on("error", (error) => Log.warn(`Voice commands could not start: ${error.message}`));
		recognizer.on("close", (code) => {
			this.recognizer = null;
			this.setListening(false);
			if (!this.stopping && code === RECORDER_FAILURE) {
				this.retryTimer = setTimeout(() => this.startRecognizer(), RETRY_DELAY);
			}
		});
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
		clearTimeout(this.retryTimer);
		if (!this.recognizer) return;
		return new Promise((resolve) => {
			this.recognizer.once("close", resolve);
			this.recognizer.kill();
		});
	}
});
