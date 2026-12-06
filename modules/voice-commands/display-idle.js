const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { browserEnvironment } = require("../workout/browser-environment.js");

const runFile = promisify(execFile);
const defaultIdleSeconds = 300;
const maximumIdleSeconds = Math.floor(2_147_483_647 / 1000);

function displaySettings (env = process.env, platform = process.platform) {
	const input = env.MM_DISPLAY_IDLE_SECONDS?.trim();
	const seconds = /^\d+$/.test(input ?? "") ? Number(input) : defaultIdleSeconds;
	if (platform !== "linux" || seconds === 0) return null;
	const idleSeconds = seconds <= maximumIdleSeconds ? seconds : defaultIdleSeconds;
	return { idleSeconds, output: env.MM_DISPLAY_OUTPUT?.trim(), env };
}

async function wlopm (args, env, run) {
	const desktop = browserEnvironment(env);
	if (!desktop.WAYLAND_DISPLAY) throw new Error("Could not find the Pi’s Wayland desktop.");
	let result;
	try {
		result = await run("wlopm", ["--json", ...args], {
			env: desktop, timeout: 3000, killSignal: "SIGKILL", maxBuffer: 32 * 1024
		});
	} catch (error) {
		if (error.code === "ENOENT") throw new Error("Install wlopm on the Pi for display standby.");
		const detail = error.stderr?.trim() || (error.killed ? "operation timed out" : error.message);
		throw new Error(`wlopm failed. ${detail}`);
	}
	try {
		return JSON.parse(result.stdout);
	} catch {
		throw new Error("wlopm did not return a readable display status.");
	}
}

async function checkDisplay ({ output, env = process.env, run = runFile } = {}) {
	const displays = await wlopm([], env, run);
	if (!Array.isArray(displays)) throw new Error("wlopm did not list the Wayland outputs.");
	const candidates = displays.filter((display) => output ? display?.output === output : /^HDMI-[\w-]+$/.test(display?.output));
	if (!output && candidates.length > 1) throw new Error("Set MM_DISPLAY_OUTPUT to the mirror’s HDMI output from wlopm.");
	const target = candidates[0];
	const mode = target?.["power-mode"];
	if (!target || target.output.startsWith("*") || !["on", "off"].includes(mode)) {
		throw new Error(output ? `Could not read the power mode for ${output}.` : "Could not find an HDMI output with wlopm.");
	}
	return { output: target.output, on: mode === "on" };
}

async function restoreDisplayRotation ({ output, transform, env = process.env, run = runFile }) {
	const desktop = browserEnvironment(env);
	if (!desktop.WAYLAND_DISPLAY) return;
	if (!/^HDMI-[\w-]+$/.test(output ?? "") || !["normal", "90", "180", "270"].includes(transform)) {
		throw new Error("Set displayRotation to an exact HDMI output and a transform of normal, 90, 180, or 270.");
	}
	try {
		await run("wlr-randr", ["--output", output, "--transform", transform], {
			env: desktop, timeout: 3000, killSignal: "SIGKILL", maxBuffer: 32 * 1024
		});
	} catch (error) {
		if (error.code === "ENOENT") throw new Error("Install wlr-randr on the Pi to restore display rotation.");
		const detail = error.stderr?.trim() || (error.killed ? "operation timed out" : error.message);
		throw new Error(`wlr-randr failed for ${output}. ${detail}`);
	}
}

function createDisplayPower ({ output, env = process.env, run = runFile, restoreRotation } = {}) {
	let target = output;
	return async (on) => {
		const status = await checkDisplay({ output: target, env, run });
		target = status.output;
		if (status.on !== on) {
			const mode = on ? "on" : "off";
			const changed = await wlopm([`--${mode}`, target], env, run);
			if (!Array.isArray(changed?.errors)) throw new Error("wlopm did not confirm a display power change.");
			if (changed.errors.length) throw new Error(`wlopm could not set ${target} ${mode}. ${changed.errors[0]?.error ?? ""}`.trim());
			const verified = await checkDisplay({ output: target, env, run });
			if (verified.on !== on) throw new Error(`Wayland did not report ${target} ${mode}.`);
		}
		if (on) await restoreRotation?.(target);
	};
}

class DisplayIdle {
	#active = false;
	#appliedOn;
	#desiredOn = true;
	#asleep = false;
	#inhibitors = new Set();
	#pending = 0;
	#queue = Promise.resolve();
	#timer;
	#idleGeneration = 0;
	#lastError;

	constructor ({ idleSeconds = defaultIdleSeconds, output, env, restoreRotation, setPower = createDisplayPower({ output, env, restoreRotation }), beforeStandby, onState = () => {}, onError = () => {} } = {}) {
		this.idleMs = idleSeconds * 1000;
		this.setPower = setPower;
		this.beforeStandby = beforeStandby;
		this.onState = onState;
		this.onError = onError;
	}

	get asleep () {
		return this.#asleep;
	}

	start () {
		if (this.#active) return this.#queue;
		this.#active = true;
		return this.activity();
	}

	activity () {
		if (!this.#active) return this.#queue;
		const wake = this.#request(true);
		this.#resetTimer();
		return wake;
	}

	setInhibited (source, active = false) {
		if (this.#inhibitors.has(source) === active) return this.#queue;
		if (active) this.#inhibitors.add(source);
		else this.#inhibitors.delete(source);
		return this.activity();
	}

	stop () {
		if (!this.#active) return this.#queue;
		this.#active = false;
		this.#inhibitors.clear();
		this.#resetTimer();
		return this.#request(true);
	}

	#resetTimer () {
		const generation = ++this.#idleGeneration;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (!this.#active || this.#appliedOn !== true || !this.#desiredOn || this.#inhibitors.size) return;
		this.#timer = setTimeout(() => this.#request(false, generation), this.idleMs);
		this.#timer.unref();
	}

	#request (on, generation) {
		if (this.#desiredOn === on && (this.#appliedOn === on || this.#pending)) return this.#queue;
		this.#desiredOn = on;
		this.#pending++;
		this.#queue = this.#queue.then(() => this.#apply(on, generation)).finally(() => this.#pending--);
		return this.#queue;
	}

	async #apply (on, generation) {
		if (this.#desiredOn !== on || this.#appliedOn === on) return;
		if (!on && generation !== this.#idleGeneration) return;
		if (!on && this.beforeStandby) {
			let allowed;
			try {
				allowed = await this.beforeStandby();
			} catch (error) {
				this.#reportError(error);
				allowed = false;
			}
			if (this.#desiredOn || generation !== this.#idleGeneration) return;
			if (allowed === false) {
				this.#desiredOn = true;
				this.#resetTimer();
				return;
			}
		}
		try {
			await this.setPower(on);
		} catch (error) {
			this.#appliedOn = undefined;
			this.#reportError(error);
			if (!on && !this.#desiredOn) {
				// A failed standby verification may follow a successful power write.
				// Restore the mirror immediately rather than leaving its state unknown.
				this.#request(true);
			}
			return;
		}
		this.#appliedOn = on;
		this.#lastError = undefined;
		if (this.#desiredOn !== on) return;
		if (this.#asleep === on) {
			this.#asleep = !on;
			this.onState(this.#asleep);
		}
		if (on) this.#resetTimer();
	}

	#reportError (error) {
		if (this.#lastError === error.message) return;
		this.#lastError = error.message;
		this.onError(error);
	}
}

module.exports = { checkDisplay, createDisplayPower, DisplayIdle, displaySettings, restoreDisplayRotation };
