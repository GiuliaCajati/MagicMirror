const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const callApp = /\b(?:chromium|chrome|dot)\b/i;
const captureClasses = new Set(["Stream/Input/Audio", "Stream/Input/Video"]);

function hasActiveBrowserCall (objects) {
	return objects.some(({ type, info }) => {
		if (type !== "PipeWire:Interface:Node" || info?.state !== "running") return false;
		const properties = info.props ?? {};
		return captureClasses.has(properties["media.class"])
			&& ["application.name", "application.process.binary", "application.id", "node.name"].some((key) => callApp.test(properties[key] ?? ""));
	});
}

async function readBrowserCall (env, signal) {
	const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
	const { stdout } = await exec("pw-dump", [], {
		env: { ...env, XDG_RUNTIME_DIR: runtime }, signal, timeout: 1800, maxBuffer: 4 * 1024 * 1024
	});
	return hasActiveBrowserCall(JSON.parse(stdout));
}

module.exports = { hasActiveBrowserCall, readBrowserCall };
