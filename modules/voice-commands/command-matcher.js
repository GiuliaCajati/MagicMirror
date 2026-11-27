const MIN_ACTION_CONFIDENCE = 0.8;
const wakePhrases = ["hey magic", "hey mirror"];

const actions = {
	calendar: {
		OPEN_CALENDAR: ["open", "show"],
		CLOSE_CALENDAR: ["close", "hide", "exit"]
	},
	workout: {
		START_WORKOUT: ["start", "open", "play", "begin"],
		STOP_WORKOUT: ["stop", "close", "end", "exit"]
	}
};

const spokenTargets = {
	calendar: ["calendar", "colander"],
	workout: ["workout", "work out", "workouts"]
};

const browserOpeningVerbs = ["open", "open up", "go to", "launch"];
const browserTargets = [
	["OPEN_YOUTUBE", ["youtube", "you tube"]],
	["OPEN_GOOGLE", ["google"]],
	["OPEN_CHATGPT", ["chatgpt", "chat gpt", "chat g p t", "chat g p tee"]]
];

const fixedPhrases = new Map([
	["START_VIDEO", ["start video", "start the video", "play video", "play the video"]],
	["PAUSE_WORKOUT", ["pause", "pause playback", "pause video", "pause the video", "pause workout", "pause my workout", "pause the workout"]],
	["RESUME_WORKOUT", ["resume", "resume video", "resume the video", "resume workout", "resume my workout", "resume the workout", "keep playing", "continue playing"]],
	["WORKOUT_VOLUME_UP", ["volume up", "turn up the volume", "turn the volume up", "put the volume up", "put volume up", "turn it up", "louder"]],
	["WORKOUT_VOLUME_DOWN", ["volume down", "turn down the volume", "turn the volume down", "put the volume down", "put volume down", "turn it down", "quieter"]],
	["REWIND_WORKOUT", ["go back thirty seconds", "go back 30 seconds", "rewind thirty seconds", "rewind 30 seconds"]],
	["ADVANCE_WORKOUT", ["skip ahead thirty seconds", "skip ahead 30 seconds", "fast forward thirty seconds", "fast forward 30 seconds"]],
	["PLAY_MEDIA", ["play", "press play", "play something"]],
	["CLOSE_YOUTUBE", ["close youtube", "close you tube"]],
	["CLOSE_ALL_WINDOWS", ["close all open windows", "close all the open windows", "close all windows", "close all the windows", "close all browser windows", "close everything"]],
	["CLOSE_BROWSER", ["close browser", "close the browser", "back to mirror", "back to the mirror", "show the mirror"]]
]);
for (const [action, targets] of browserTargets) {
	const phrases = targets.flatMap((target) => browserOpeningVerbs.map((verb) => `${verb} ${target}`));
	fixedPhrases.set(action, phrases);
}
fixedPhrases.get("OPEN_YOUTUBE").push("youtube", "you tube", "play youtube", "play you tube", "play on youtube", "play on you tube");
fixedPhrases.get("OPEN_GOOGLE").push("google", "search google", "search on google");
const localOnlyPhrases = new Map([
	["phone a friend", "PHONE_A_FRIEND"],
	["restart", "RESTART_MIRROR"],
	["restart the mirror", "RESTART_MIRROR"],
	["restart magic mirror", "RESTART_MIRROR"],
	["reboot", "REBOOT_PI"],
	["reboot the pi", "REBOOT_PI"],
	["reboot the pie", "REBOOT_PI"],
	["reboot the raspberry pi", "REBOOT_PI"],
	["reboot the raspberry pie", "REBOOT_PI"]
]);
const resultPhrases = [
	["play the first one", "play number one", "play number 1", "play result one", "play result 1"],
	["play the second one", "play number two", "play number 2", "play result two", "play result 2"],
	["play the third one", "play number three", "play number 3", "play result three", "play result 3"]
];
const dictationCommands = [
	{
		action: "SEARCH_YOUTUBE",
		prefixes: ["search youtube for", "search you tube for", "search on you tube for", "open you tube and search for"],
		pattern: /^(?:search\s+(?:on\s+)?you\s*tube|open\s+you\s*tube\s+and\s+search)(?:\s+for)?(?=\s|$)/i
	},
	{
		action: "SEARCH_GOOGLE",
		prefixes: ["search google for", "search on google for", "open google and search for", "google", "look up"],
		pattern: /^(?:(?:search\s+(?:on\s+)?google|open\s+google\s+and\s+search)(?:\s+for)?|google|look\s+up)(?=\s|$)/i
	},
	{
		action: "SEARCH_CURRENT_SITE",
		prefixes: ["search for", "search"],
		pattern: /^search(?:\s+for)?(?=\s|$)/i
	},
	{ action: "TYPE_TEXT", prefixes: ["type"], pattern: /^type(?=\s|$)/i },
	{
		action: "SHOW_YOUTUBE_RESULTS",
		prefixes: ["show youtube results for", "show you tube results for"],
		pattern: /^show\s+you\s*tube\s+results\s+for(?=\s|$)/i
	},
	{ action: "PLAY_SAVED_WORKOUT", prefixes: ["play my"], pattern: /^play\s+my(?=\s|$)/i },
	{
		action: "PLAY_YOUTUBE",
		prefixes: ["play", "play on youtube", "play on you tube", "watch"],
		pattern: /^(?:play|watch)(?:\s+(?:on\s+)?you\s*tube)?(?=\s|$)/i
	}
];
const negation = /^(?:(?:can|could|would) you\s+)?(?:don['’]?t|do\s+not|not|never|no)\b/i;
const commandGrammar = ["[unk]", "please", "show me", "start me"];
for (const [target, targetActions] of Object.entries(actions)) {
	const verbs = Object.values(targetActions).flat();
	for (const verb of verbs) {
		for (const name of spokenTargets[target]) {
			commandGrammar.push(`${verb} ${name}`, `${verb} my ${name}`, `${verb} the ${name}`);
		}
	}
}
// Use spelled numbers and letters with the small English Vosk model.
const spokenCommands = [
	...commandGrammar.slice(1),
	...Array.from(fixedPhrases.values()).flat(),
	...localOnlyPhrases.keys(),
	...resultPhrases.flat(),
	"search", "search for", "type",
	...dictationCommands.flatMap(({ prefixes }) => prefixes.map((prefix) => `${prefix} [unk]`))
].filter((phrase) => !/\d|\b(?:chatgpt|gpt)\b/.test(phrase));
for (const wake of wakePhrases) {
	commandGrammar.push(wake, `${wake} [unk]`, ...spokenCommands.map((phrase) => `${wake} ${phrase}`));
}

function isWithinOneEdit (word, target) {
	if (word === target) return true;
	if (Math.abs(word.length - target.length) > 1) return false;

	let index = 0;
	while (word[index] === target[index]) index++;
	if (word.length > target.length) return word.slice(index + 1) === target.slice(index);
	if (word.length < target.length) return word.slice(index) === target.slice(index + 1);
	return word.slice(index + 1) === target.slice(index + 1)
		|| (word[index] === target[index + 1] && word[index + 1] === target[index] && word.slice(index + 2) === target.slice(index + 2));
}

function spokenRequest (transcript) {
	return transcript.trim()
		.replace(/^hey (?:magic|mirror)(?:[\s,.!?]+|$)/i, "")
		.replace(/^please[\s,]+/i, "")
		.trim();
}

function commandRequest (transcript) {
	return spokenRequest(transcript).replace(/^(?:can|could|would) you\s+(?:please\s+)?/i, "");
}

function matchDictationPrefix (request) {
	for (const { action, pattern } of dictationCommands) {
		const match = request.match(pattern);
		if (match) return { prefix: match[0], action };
	}
	return null;
}

function dictatedCommand (action, value) {
	const query = action === "PLAY_YOUTUBE" ? value.replace(/\s+on\s+you\s*tube[.!?]*$/i, "").trim() : value;
	if (action === "PLAY_YOUTUBE" && /^(?:result(?:\s+number)?|number)\s+\w+[.!?]*$/i.test(query)) return null;
	return query ? { action, value: query } : null;
}

function matchCommand (transcript, words = [], minimumConfidence = MIN_ACTION_CONFIDENCE) {
	if (transcript.includes("[unk]")) return null;
	const request = commandRequest(transcript);
	if (negation.test(request)) return null;
	const phrase = request.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.replace(/ please$/, "")
		.replace(/\bwork out\b/g, "workout");
	const spokenVerb = words.find((entry) => entry.word === phrase.split(" ")[0]);
	if (spokenVerb && spokenVerb.conf < minimumConfidence) return null;
	for (const [action, phrases] of fixedPhrases) {
		if (phrases.includes(phrase)) return action;
	}
	const index = resultPhrases.findIndex((phrases) => phrases.includes(phrase));
	if (index !== -1) return { action: "PLAY_YOUTUBE_RESULT", value: index + 1 };

	const match = phrase.match(/^([a-z]+) (?:me )?(?:(?:my|the) )?([a-z]+)$/);
	if (match) {
		const [, verb, word] = match;
		const correctedWord = word === "colander" ? "calendar" : word;
		const target = Object.keys(actions).find((name) => isWithinOneEdit(correctedWord, name));
		const action = Object.entries(actions[target] ?? {}).find(([, verbs]) => verbs.includes(verb))?.[0];
		if (action) return action;
	}

	const dictation = matchDictationPrefix(request);
	return dictation && dictatedCommand(dictation.action, request.slice(dictation.prefix.length).trim());
}

const legacyActions = Object.values(actions).flatMap((target) => Object.keys(target));
const fixedActions = [...legacyActions, ...fixedPhrases.keys()];

function recoverDictatedArgument (text, words = [], dictationWords = [], minimumPrefixWords = 1) {
	if (!text || !dictationWords.length) return null;
	const request = commandRequest(text);
	const openEnded = matchDictationPrefix(request);
	if (!openEnded) return null;
	const prefixWords = openEnded.prefix.split(/\s+/).length;
	if (prefixWords < minimumPrefixWords) return null;

	// The small grammar can identify the command even if free dictation mishears it.
	const start = text.split(" ").length - request.split(" ").length;
	const end = words[start + prefixWords - 1]?.end;
	if (!Number.isFinite(end) || words[start]?.conf < MIN_ACTION_CONFIDENCE) return null;
	const value = dictationWords
		.filter((word) => (word.start + word.end) / 2 >= end)
		.map((word) => word.word)
		.join(" ");
	if (!value || value.includes("[unk]")) return null;
	return dictatedCommand(openEnded.action, value);
}

function interpretUtterance ({ text, result, dictation, dictationWords, searchContinuation, typeContinuation }) {
	if (dictation === undefined) {
		const constrained = text ? matchCommand(text, result) : null;
		return { command: legacyActions.includes(constrained) ? constrained : null };
	}
	if (searchContinuation || typeContinuation) {
		const value = dictation.trim();
		const action = typeContinuation ? "TYPE_TEXT" : "SEARCH_CURRENT_SITE";
		return { command: value ? { action, value } : null };
	}
	const request = spokenRequest(dictation);
	if (negation.test(commandRequest(request))) return { command: null };
	if (/^type[.!?]*$/i.test(commandRequest(request))) return { command: null };
	const localCommand = localOnlyPhrases.get(request.toLowerCase().replace(/\bmagicmirror\b/g, "magic mirror").replace(/[.!?]+$/, ""));
	if (localCommand) return { command: localCommand };
	// The closed grammar can recover the assistant wake command without sending it to Ollama.
	if (/^(?:phone|found) (?:a )?friend$/i.test(request) && text && spokenRequest(text) === "phone a friend"
		&& result?.find(({ word }) => word === "phone")?.conf >= MIN_ACTION_CONFIDENCE) {
		return { command: "PHONE_A_FRIEND" };
	}

	// An explicit wake lets the constrained decoder accept a less certain command.
	const constrained = text ? matchCommand(text, result, 0.65) : null;
	const fixed = fixedActions.includes(constrained) || constrained?.action === "PLAY_YOUTUBE_RESULT";
	let command = matchCommand(request);
	// Treat a bare “search…” as a fallback when the grammar heard a more specific prefix.
	if (command?.action === "SEARCH_CURRENT_SITE" && matchDictationPrefix(commandRequest(request))?.prefix.toLowerCase() === "search") {
		command = recoverDictatedArgument(text, result, dictationWords, 2) ?? command;
	}
	command ??= fixed ? constrained : recoverDictatedArgument(text, result, dictationWords);
	return { command, request };
}

module.exports = { commandGrammar, fixedActions, interpretUtterance, matchCommand, wakePhrases };
