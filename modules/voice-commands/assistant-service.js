const { spawn } = require("node:child_process");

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

function speakReply (text, signal) {
	const env = { ...process.env };
	env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
	return new Promise((resolve, reject) => {
		const child = spawn("espeak-ng", ["--stdin", "-v", "en-us", "-s", "165"], {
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
			else reject(failure ?? new Error("eSpeak NG could not play audio"));
		});
		child.stdin.end(text);
	});
}

module.exports = { askAssistant, speakReply };
