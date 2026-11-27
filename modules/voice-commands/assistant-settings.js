const { mkdir, rename, rm, writeFile } = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { isIP } = require("node:net");
const { homedir } = require("node:os");
const { dirname, resolve } = require("node:path");

function settingsPath (home = homedir()) {
	return resolve(home, ".config", "magicmirror", "assistant.json");
}

function ollamaAddress (input) {
	const address = input.trim();
	if (!address) throw new Error("Enter Dylan’s PC address.");
	const hasScheme = /^https?:\/\//i.test(address);
	const host = isIP(address) === 6 ? `[${address}]` : address;
	const url = new URL(hasScheme ? address : `http://${host}`);
	if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
		throw new Error("Use a hostname, IP address, or Ollama base URL.");
	}
	if (!hasScheme && !/:\d+$/.test(host)) url.port = "11434";
	return url.origin;
}

function isLocalModelName (name) {
	return typeof name === "string" && /^[\w./:-]{1,256}$/.test(name) && !/(?:-cloud|:cloud)(?::[^/]+)?$/i.test(name);
}

function readAssistantSettings (file = settingsPath()) {
	try {
		const settings = JSON.parse(readFileSync(file, "utf8"));
		if (!isLocalModelName(settings?.model)) return { enabled: false };
		return { enabled: settings.enabled === true, url: ollamaAddress(settings.url), model: settings.model };
	} catch (error) {
		// A missing file leaves the older optional voice-command configuration available.
		return error.code === "ENOENT" ? null : { enabled: false };
	}
}

async function saveAssistantSettings (settings, file = settingsPath()) {
	await mkdir(dirname(file), { recursive: true, mode: 0o700 });
	const pending = `${file}.${randomUUID()}`;
	try {
		await writeFile(pending, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		await rename(pending, file);
	} finally {
		await rm(pending, { force: true });
	}
}

async function listLocalModels (url) {
	const response = await fetch(new URL("/api/tags", url), {
		redirect: "error",
		signal: AbortSignal.timeout(5000)
	});
	if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`);
	const { models } = await response.json();
	if (!Array.isArray(models)) throw new Error("Ollama did not return a model list.");
	return [...new Set(models.flatMap((entry) => {
		const name = entry?.name || entry?.model;
		if (!isLocalModelName(name) || !Number.isFinite(entry.size) || entry.size <= 0 || entry.remote_host || entry.remote_model) return [];
		return [name];
	}))];
}

module.exports = { settingsPath, ollamaAddress, readAssistantSettings, saveAssistantSettings, listLocalModels };
