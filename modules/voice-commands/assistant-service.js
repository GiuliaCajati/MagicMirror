const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const voiceData = join(__dirname, ".voice-data");
const piperPython = join(voiceData, ".piper-venv", "bin", "python");
const piperModel = join(voiceData, "piper-voices", "en_US-lessac-medium.onnx");

async function askAssistant (question, { url, model }, signal) {
	try {
		const response = await fetch(new URL("/api/chat", url), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model,
				messages: [
					{ role: "system", content: "You are a voice assistant on a mirror. Answer in plain speech in one or two short sentences. Do not use Markdown." },
					{ role: "user", content: question }
				],
				stream: false,
				think: false,
				options: { num_predict: 96 }
			}),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
		});
		if (!response.ok) return null;
		const content = (await response.json())?.message?.content;
		return typeof content === "string" ? content.replace(/\s+/g, " ").trim().slice(0, 420) || null : null;
	} catch {
		return null;
	}
}

function playAudio (executable, args, input, signal) {
	const env = { ...process.env };
	env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, {
			env,
			stdio: ["pipe", "ignore", "ignore"],
			signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)])
		});
		let failure;
		child.on("error", (error) => { failure = error; });
		child.stdin.on("error", (error) => { failure ??= error; });
		// Wait for the audio process to close, including when it is aborted.
		child.once("close", (code) => {
			if (code === 0 && !failure) resolve();
			else reject(failure ?? new Error(`${executable} could not play audio`));
		});
		child.stdin.end(input);
	});
}

async function speakReply (text, signal, playAudibly = (play) => play()) {
	signal.throwIfAborted();
	let directory;
	let wav;
	try {
		if (existsSync(piperPython) && existsSync(piperModel) && existsSync(`${piperModel}.json`)) {
			try {
				directory = await mkdtemp(join(tmpdir(), "magicmirror-speech-"));
				const file = join(directory, "reply.wav");
				const synthesisSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
				await playAudio(piperPython, ["-m", "piper", "-m", piperModel, "-f", file], text, synthesisSignal);
				wav = file;
			} catch {
				signal.throwIfAborted();
			}
		}
		signal.throwIfAborted();
		// Preparing a WAV is silent. Suspend recognition only when sound may play.
		await playAudibly(async () => {
			signal.throwIfAborted();
			if (wav) {
				try {
					await playAudio("pw-play", [wav], "", signal);
					return;
				} catch {
					signal.throwIfAborted();
				}
			}
			await playAudio("espeak-ng", ["--stdin", "-v", "en-us", "-s", "165"], text, signal);
		});
	} finally {
		if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
	}
}

function playChime (signal) {
	const rate = 16_000;
	const length = rate / 5;
	const samples = Buffer.alloc(length * 4);
	for (const [tone, frequency] of [660, 880].entries()) {
		for (let index = 0; index < length; index++) {
			const envelope = Math.sin(Math.PI * index / length);
			const sample = 6500 * envelope * Math.sin(2 * Math.PI * frequency * index / rate);
			samples.writeInt16LE(Math.round(sample), 2 * (tone * length + index));
		}
	}
	return playAudio("pw-play", [`--rate=${rate}`, "--channels=1", "--format=s16", "-"], samples, signal);
}

module.exports = { askAssistant, playChime, speakReply };
