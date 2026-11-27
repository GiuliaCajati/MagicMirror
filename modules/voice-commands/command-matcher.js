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

const fixedPhrases = new Map([
	["START_VIDEO", ["start video", "start the video", "play video", "play the video"]],
	["PAUSE_WORKOUT", ["pause", "pause video", "pause the video", "pause workout", "pause my workout", "pause the workout"]],
	["RESUME_WORKOUT", ["resume", "resume video", "resume the video", "resume workout", "resume my workout", "resume the workout", "keep playing"]],
	["WORKOUT_VOLUME_UP", ["volume up", "turn up the volume", "turn the volume up", "put the volume up", "put volume up"]],
	["WORKOUT_VOLUME_DOWN", ["volume down", "turn down the volume", "turn the volume down", "put the volume down", "put volume down"]],
	["REWIND_WORKOUT", ["go back thirty seconds", "go back 30 seconds"]],
	["ADVANCE_WORKOUT", ["skip ahead thirty seconds", "skip ahead 30 seconds"]],
	["OPEN_YOUTUBE", ["open youtube", "open you tube"]],
	["CLOSE_YOUTUBE", ["close youtube", "close you tube"]]
]);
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
	["play the first one", "play number one", "play number 1"],
	["play the second one", "play number two", "play number 2"],
	["play the third one", "play number three", "play number 3"]
];
const openEndedPrefixes = ["search youtube for", "search you tube for", "search for", "show youtube results for", "show you tube results for", "play my"];
const searchPrefix = /^search(?:\s+(you\s*tube))?\s+for(?=\s|$)/i;
const youtubeResultsPrefix = /^show\s+you\s*tube\s+results\s+for(?=\s|$)/i;
const savedPrefix = /^play\s+my(?=\s|$)/i;
const commandGrammar = ["[unk]", "please", "show me", "start me"];
for (const [target, targetActions] of Object.entries(actions)) {
	const verbs = Object.values(targetActions).flat();
	for (const verb of verbs) {
		for (const name of spokenTargets[target]) {
			commandGrammar.push(`${verb} ${name}`, `${verb} my ${name}`, `${verb} the ${name}`);
		}
	}
}
const spokenCommands = [
	...commandGrammar.slice(1),
	...Array.from(fixedPhrases.values()).flat(),
	...localOnlyPhrases.keys(),
	...resultPhrases.flat(),
	"search", "search for",
	...openEndedPrefixes.map((prefix) => `${prefix} [unk]`)
].filter((phrase) => !/\d/.test(phrase));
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

function matchOpenEndedPrefix (request) {
	const search = request.match(searchPrefix);
	if (search) return { prefix: search[0], action: search[1] ? "SEARCH_YOUTUBE" : "SEARCH_OPEN_YOUTUBE" };
	const results = request.match(youtubeResultsPrefix);
	if (results) return { prefix: results[0], action: "SHOW_YOUTUBE_RESULTS" };
	const saved = request.match(savedPrefix);
	return saved ? { prefix: saved[0], action: "PLAY_SAVED_WORKOUT" } : null;
}

function matchCommand (transcript, words = [], minimumConfidence = MIN_ACTION_CONFIDENCE) {
	if (transcript.includes("[unk]")) return null;
	const request = spokenRequest(transcript);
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

	const openEnded = matchOpenEndedPrefix(request);
	const value = openEnded && request.slice(openEnded.prefix.length).trim();
	return value ? { action: openEnded.action, value } : null;
}

const legacyActions = Object.values(actions).flatMap((target) => Object.keys(target));
const fixedActions = [...legacyActions, ...fixedPhrases.keys()];

function recoverDictatedArgument (text, words = [], dictationWords = []) {
	if (!text || !dictationWords.length) return null;
	const request = spokenRequest(text);
	const openEnded = matchOpenEndedPrefix(request);
	if (!openEnded) return null;

	// The small grammar can identify the command even if free dictation mishears it.
	const start = text.split(" ").length - request.split(" ").length;
	const end = words[start + openEnded.prefix.split(" ").length - 1]?.end;
	if (!Number.isFinite(end) || words[start]?.conf < MIN_ACTION_CONFIDENCE) return null;
	const value = dictationWords
		.filter((word) => (word.start + word.end) / 2 >= end)
		.map((word) => word.word)
		.join(" ");
	if (!value || value.includes("[unk]")) return null;
	return { action: openEnded.action, value };
}

function interpretUtterance ({ text, result, dictation, dictationWords, searchContinuation }) {
	if (dictation === undefined) {
		const constrained = text ? matchCommand(text, result) : null;
		return { command: legacyActions.includes(constrained) ? constrained : null };
	}
	if (searchContinuation) {
		const value = dictation.trim();
		return { command: value ? { action: "SEARCH_OPEN_YOUTUBE", value } : null };
	}
	const request = spokenRequest(dictation);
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
	const command = matchCommand(request) ?? (fixed ? constrained : recoverDictatedArgument(text, result, dictationWords));
	return { command, request };
}

module.exports = { commandGrammar, fixedActions, interpretUtterance, matchCommand, wakePhrases };
