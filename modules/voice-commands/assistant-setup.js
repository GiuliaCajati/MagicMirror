const { createInterface } = require("node:readline/promises");
const { listLocalModels, ollamaAddress, readAssistantSettings, saveAssistantSettings, settingsPath } = require("./assistant-settings.js");

async function setup (args) {
	const file = settingsPath();
	const previous = readAssistantSettings(file);
	const disable = async () => {
		await saveAssistantSettings({ ...previous, enabled: false }, file);
		console.log("Ollama is disabled.");
	};
	if (args.length === 1 && args[0] === "--disable") {
		return disable();
	}
	if (args.length) throw new Error("Use node --run assistant:setup or node --run assistant:setup -- --disable.");

	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const existing = previous?.url ? ` [${previous.url}]` : "";
		const address = await terminal.question(`Dylan’s PC address${existing} (or type off): `);
		if (address.trim().toLowerCase() === "off") {
			return disable();
		}
		const url = ollamaAddress(address.trim() || previous?.url || "");
		let models;
		try {
			models = await listLocalModels(url);
		} catch {
			throw new Error(`Could not read /api/tags from ${url}. Check that Dylan’s PC is awake and Ollama is reachable from the Pi.`);
		}
		if (!models.length) throw new Error("Ollama has no downloaded local models. Download a model on Dylan’s PC and try again.");
		models.forEach((model, index) => console.log(`  ${index + 1}. ${model}`));
		const selection = (await terminal.question("Choose a model number: ")).trim();
		const model = /^\d+$/.test(selection) && models[Number(selection) - 1];
		if (!model) throw new Error("Choose one of the model numbers shown and run setup again.");
		await saveAssistantSettings({ enabled: true, url, model }, file);
		console.log(`Saved ${model} in ${file}.`);
	} finally {
		terminal.close();
	}
}

setup(process.argv.slice(2)).catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
