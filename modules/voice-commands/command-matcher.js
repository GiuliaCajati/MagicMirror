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
const profileSwitchPhrases = new Map([
	["switch to home", "home"],
	["switch to home profile", "home"],
	["switch to the home profile", "home"],
	["switch to giulia", "giulia"],
	["switch to julia", "giulia"],
	["switch to dylan", "dylan"],
	["switch to dillon", "dylan"],
	["switch to dylan's profile", "dylan"],
	["switch to dillon's profile", "dylan"],
	["switch to dylan profile", "dylan"],
	["switch to dillon profile", "dylan"]
]);
const normalizedProfileSwitchPhrases = new Map(Array.from(profileSwitchPhrases, ([phrase, profile]) => [normalizeSpeech(phrase), profile]));

const fixedPhrases = new Map([
	["START_WORKOUT_TIMER", ["start workout timer", "start the workout timer", "start my workout timer"]],
	["STOP_WORKOUT_TIMER", ["stop workout timer", "stop the workout timer", "cancel workout timer", "cancel the workout timer"]],
	["START_VIDEO", ["start video", "start the video", "play video", "play the video"]],
	["PAUSE_WORKOUT", ["pause", "pause it", "pause playback", "pause video", "pause the video", "pause workout", "pause my workout", "pause the workout"]],
	["RESUME_WORKOUT", ["resume", "resume it", "resume video", "resume the video", "resume workout", "resume my workout", "resume the workout", "keep playing", "continue playing", "play again", "unpause"]],
	["WORKOUT_VOLUME_UP", ["volume up", "turn up the volume", "turn up volume", "turn the volume up", "put the volume up", "put volume up", "turn it up", "louder", "make it louder", "raise the volume", "increase the volume"]],
	["WORKOUT_VOLUME_DOWN", ["volume down", "turn down the volume", "turn down volume", "turn the volume down", "put the volume down", "put volume down", "turn it down", "quieter", "make it quieter", "lower the volume", "decrease the volume"]],
	["REWIND_WORKOUT", ["go back thirty seconds", "go back 30 seconds", "rewind thirty seconds", "rewind 30 seconds"]],
	["ADVANCE_WORKOUT", ["skip ahead thirty seconds", "skip ahead 30 seconds", "fast forward thirty seconds", "fast forward 30 seconds"]],
	["PLAY_MEDIA", ["play", "press play", "play something"]],
	["CLOSE_YOUTUBE", ["close youtube", "close you tube"]],
	["CLOSE_ALL_WINDOWS", ["close all open windows", "close all the open windows", "close all windows", "close all the windows", "close all browser windows", "close everything"]],
	["CLOSE_BROWSER", ["back to mirror", "back to the mirror", "show the mirror", "close browser", "close the browser"]]
]);
for (const [action, targets] of browserTargets) {
	const phrases = targets.flatMap((target) => browserOpeningVerbs.map((verb) => `${verb} ${target}`));
	fixedPhrases.set(action, phrases);
}
fixedPhrases.get("OPEN_YOUTUBE").push("youtube", "you tube", "play youtube", "play you tube", "play on youtube", "play on you tube");
fixedPhrases.get("OPEN_GOOGLE").push("google", "search google", "search on google");
const fixedActions = [...Object.values(actions).flatMap(Object.keys), ...fixedPhrases.keys()];
const sidebarPhrases = (direction) => ["sidebar", "side bar", "recommendations", "suggestions"].flatMap((label) => [
	`scroll the ${label} ${direction}`, `scroll ${label} ${direction}`,
	`scroll ${direction} the ${label}`, `scroll ${direction} ${label}`
]);
const calendarViewPhrases = (view) => [
	`${view} view`, `calendar ${view} view`, `show ${view} view`, `show me ${view} view`, `show me the ${view} view`,
	`show the ${view} view`, `open ${view} view`, `switch to ${view} view`,
	`show calendar in ${view} view`, `show me the calendar in ${view} view`
];
const localPhrases = new Map([
	["HELP", ["help", "what can i say", "what commands can i say", "what can i do"]],
	["MORE_HELP", ["more", "more commands", "more examples"]],
	["REPEAT", ["repeat that", "say that again", "say it again", "what did you say"]],
	["TRY_AGAIN", ["try again", "start over", "new search", "search again"]],
	["CANCEL", ["cancel", "cancel that", "never mind", "nevermind"]],
	["SCROLL_DOWN", ["scroll down", "go down", "scroll", "page down", "scroll a little", "scroll down a little", "scroll down a bit", "scroll down a little bit"]],
	["SCROLL_UP", ["scroll up", "go up", "page up", "scroll up a little", "scroll up a bit", "scroll up a little bit"]],
	["BACK_TO_RESULTS", ["back to results", "back to the results", "go back to results", "show the results", "back to search results"]],
	["SKIP_YOUTUBE_AD", ["skip ad", "skip the ad", "skip this ad", "skip that ad", "skip the commercial", "skip add", "skid ad", "skid add"]],
	["YOUTUBE_FULLSCREEN", ["full screen", "fullscreen", "go full screen", "make it full screen", "make it fullscreen", "make the video full screen", "make the video fullscreen", "put it in full screen", "enter full screen", "enter fullscreen", "full screen the video"]],
	["YOUTUBE_EXIT_FULLSCREEN", ["exit full screen", "exit fullscreen", "leave full screen", "leave fullscreen", "back to the bottom panel", "back to the workout panel"]],
	["YOUTUBE_SIDEBAR_DOWN", [...sidebarPhrases("down"), "scroll sidebar", "scroll side bar", "scroll the sidebar", "scroll the side bar", "scroll recommendations"]],
	["YOUTUBE_SIDEBAR_UP", sidebarPhrases("up")],
	["SEARCH_LAST_YOUTUBE", ["search that on youtube", "search that on you tube", "search this on youtube", "try that on youtube", "try that on you tube"]],
	["SEARCH_LAST_GOOGLE", ["search that on google", "search this on google", "try that on google", "look that up on google", "google that"]],
	["WORKOUT_MUTE", ["mute", "mute it", "mute the video", "mute the sound"]],
	["WORKOUT_UNMUTE", ["unmute", "unmute it", "unmute the video", "unmute the sound"]],
	["WORKOUT_VOLUME_STATUS", ["what s the volume", "what is the volume", "check the volume", "volume level"]],
	["SPEAKER_VOLUME_UP", ["speaker volume up", "turn up the speakers", "turn up the speaker volume", "make the mirror louder"]],
	["SPEAKER_VOLUME_DOWN", ["speaker volume down", "turn down the speakers", "turn down the speaker volume", "make the mirror quieter"]],
	["CALENDAR_NEXT", ["what s next", "what is next", "next event", "what s my next event", "what is my next event", "what s next on the calendar"]],
	["CALENDAR_TOMORROW", ["what s on tomorrow", "what is on tomorrow", "what s on the calendar tomorrow", "what do i have tomorrow"]],
	["CALENDAR_DAY_VIEW", calendarViewPhrases("day")],
	["CALENDAR_WEEK_VIEW", [...calendarViewPhrases("week"), "show this week", "show me this week", "show the week", "show me the week", "calendar for this week", "show calendar for this week", "what s on this week"]],
	["CALENDAR_NEXT_WEEK_VIEW", ["show next week", "show me next week", "next week", "calendar for next week", "show calendar for next week", "show me my calendar for next week", "what s on next week", "what s on the calendar next week"]],
	["WEATHER_NOW", ["how s the weather", "how is the weather", "what s the weather", "weather"]],
	["WEATHER_HIGH", ["what s the high today", "what is the high today", "high today"]],
	["WEATHER_RAIN", ["will it rain today", "is it going to rain today", "rain today"]],
	["WEATHER_TOMORROW", ["weather tomorrow", "what s the weather tomorrow", "how s the weather tomorrow"]],
	["ABOUT_TOMORROW", ["what about tomorrow", "how about tomorrow"]],
	["TIMER_LEFT", ["how much time is left", "how much time is left on the timer", "time left", "timer status"]],
	["TIMER_CANCEL", ["cancel timer", "cancel the timer", "stop the timer"]]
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
const numbers = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const ordinals = "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");
const choiceHomophones = new Map([["won", 1], ["to", 2], ["too", 2], ["for", 4]]);
const volumeActions = {
	WORKOUT_VOLUME_UP: "volume-up",
	WORKOUT_VOLUME_DOWN: "volume-down",
	WORKOUT_VOLUME_SET: "volume-set",
	WORKOUT_MUTE: "mute",
	WORKOUT_UNMUTE: "unmute",
	WORKOUT_VOLUME_STATUS: "volume-status"
};
const dictationCommands = [
	{
		action: "SEARCH_YOUTUBE",
		example: "search YouTube for beginner Pilates",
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
		example: "search",
		prefixes: ["search for", "search", "find"],
		pattern: /^(?:search(?:\s+for)?|find)(?=\s|$)/i
	},
	{ action: "TYPE_TEXT", example: "type YouTube", prefixes: ["type"], pattern: /^type(?=\s|$)/i },
	{
		action: "SHOW_YOUTUBE_RESULTS",
		prefixes: ["show youtube results for", "show you tube results for"],
		pattern: /^show\s+you\s*tube\s+results\s+for(?=\s|$)/i
	},
	{ action: "PLAY_SAVED_WORKOUT", prefixes: ["play my"], pattern: /^play\s+my(?=\s|$)/i },
	{
		action: "CALENDAR_DAY_VIEW",
		prefixes: ["day view for", "show day view for", "show calendar for", "show my calendar for", "calendar for"],
		pattern: /^(?:(?:show|open|switch to)(?: me)? (?:the |my )?)?(?:(?:calendar (?:in )?)?day view(?: (?:for|on|of))?|calendar (?:for|on|of))(?=\s|$)/i
	},
	{
		action: "CALENDAR_WEEK_VIEW",
		prefixes: ["week view for", "show week view for", "week of", "show week of", "show the week of"],
		pattern: /^(?:(?:show|open|switch to)(?: me)? (?:the |my )?)?(?:calendar (?:in )?)?week(?: view(?: (?:for|of|starting))?| (?:for|of|starting))(?=\s|$)/i
	},
	{
		action: "ADD_EVENT",
		example: "add spin class tomorrow from six to seven P M",
		prefixes: ["add", "add event", "add an event", "add a calendar event", "schedule", "create an event"],
		pattern: /^(?:(?:add|schedule)(?:\s+(?:(?:an?|the)\s+)?(?:calendar\s+)?event)?|create\s+(?:(?:an?|the)\s+)?(?:calendar\s+)?event)(?=\s|$)/i
	},
	{
		action: "MOVE_EVENT",
		example: "move tomorrow’s spin class to eight P M",
		prefixes: ["move", "move event", "reschedule"],
		pattern: /^(?:move|reschedule)(?:\s+(?:the\s+)?event)?(?=\s|$)/i
	},
	{
		action: "REMOVE_EVENT",
		example: "remove spin class on Saturday",
		prefixes: ["remove", "remove event", "delete", "delete event"],
		pattern: /^(?:remove|delete)(?:\s+(?:the\s+)?event)?(?=\s|$)/i
	},
	{
		action: "SET_TIMER",
		example: "set a 90-second rest timer",
		prefixes: ["set a [unk] rest timer", "set a timer for [unk]", "start a timer for [unk]"],
		pattern: /^(?:set|start)(?:\s+(?:a|the))?\s+(?:(?:rest\s+)?timer(?:\s+for)?\s*)?(?=.*\b(?:seconds?|minutes?|hours?)\b)/i,
		grammar: (prefix) => prefix
	},
	{
		action: "PLAY_YOUTUBE",
		prefixes: ["play", "play on youtube", "play on you tube", "watch"],
		pattern: /^(?:play|watch)(?:\s+(?:on\s+)?you\s*tube)?(?=\s|$)/i
	}
];
const negation = /^(?:(?:can|could|would) you\s+)?(?:don['’]?t|do\s+not|not|never|no)\b/i;
const standaloneHelp = localPhrases.get("HELP")[1];
const scrollActions = ["SCROLL_DOWN", "SCROLL_UP"];
const youtubePlaybackActions = ["SKIP_YOUTUBE_AD", "YOUTUBE_FULLSCREEN", "YOUTUBE_EXIT_FULLSCREEN", "YOUTUBE_SIDEBAR_DOWN", "YOUTUBE_SIDEBAR_UP"];
const mediaContextActions = new Set([...scrollActions, ...youtubePlaybackActions, "PAUSE_WORKOUT", "RESUME_WORKOUT"]);
const choicePhrases = [
	...ordinals.map((word) => `play the ${word} one`),
	...numbers.slice(1).flatMap((word) => [`play ${word}`, `play number ${word}`, `play ${word} on you tube`])
];
const followupPhrases = [
	...choicePhrases,
	...scrollActions.flatMap((action) => localPhrases.get(action)),
	...Object.keys(volumeActions).flatMap((action) => fixedPhrases.get(action) ?? localPhrases.get(action) ?? []),
	...["PAUSE_WORKOUT", "RESUME_WORKOUT"].flatMap((action) => fixedPhrases.get(action)),
	...["BACK_TO_RESULTS", ...youtubePlaybackActions, "CANCEL", "REPEAT", "TRY_AGAIN", "MORE_HELP", "SPEAKER_VOLUME_UP", "SPEAKER_VOLUME_DOWN"].flatMap((action) => localPhrases.get(action)),
	"type", "search", "search for", "yes", "no"
];
const commandGrammar = ["[unk]", "please", "show me", "start me", standaloneHelp];
const fastCalendarCommands = [];
const legacyHelp = new Map();
for (const [target, targetActions] of Object.entries(actions)) {
	for (const [action, verbs] of Object.entries(targetActions)) {
		legacyHelp.set(action, `${verbs[0]} ${target}`);
		for (const verb of verbs) {
			for (const name of spokenTargets[target]) {
				const phrases = [`${verb} ${name}`, `${verb} my ${name}`, `${verb} the ${name}`];
				commandGrammar.push(...phrases);
				if (target === "calendar") fastCalendarCommands.push(...phrases);
			}
		}
	}
}
// Use spelled numbers and letters with the small English Vosk model.
const spokenCommands = [
	...commandGrammar.slice(1),
	...Array.from(fixedPhrases.values()).flat(),
	...profileSwitchPhrases.keys(),
	...localOnlyPhrases.keys(),
	...Array.from(localPhrases.values()).flat().map((phrase) => phrase.replace(/what s /, "what's ").replace(/how s /, "how's ")),
	...choicePhrases,
	...dictationCommands.flatMap(({ prefixes, grammar = (prefix) => `${prefix} [unk]` }) => prefixes.flatMap((prefix) => [prefix, grammar(prefix)]))
].filter((phrase) => !/\d|\b(?:chatgpt|gpt)\b/.test(phrase));
for (const wake of wakePhrases) {
	commandGrammar.push(wake, `${wake} [unk]`, ...spokenCommands.map((phrase) => `${wake} ${phrase}`));
}
// These also participate in the constrained decode while a follow-up is open.
commandGrammar.push(...followupPhrases);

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

function normalizeSpeech (text) {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function spokenNumber (text) {
	const phrase = normalizeSpeech(text);
	if (/^\d+$/.test(phrase)) return Number(phrase);
	if (numbers.includes(phrase)) return numbers.indexOf(phrase);
	const [ten, unit, extra] = phrase.split(" ");
	const index = tens.indexOf(ten);
	if (index < 2 || extra || (unit && !numbers.slice(1, 10).includes(unit))) return null;
	return index * 10 + (unit ? numbers.indexOf(unit) : 0);
}

function choiceNumber (text) {
	const phrase = withoutYouTubeSuffix(normalizeSpeech(commandRequest(text)).replace(/ please$/, ""));
	const choice = phrase.replace(/^(?:(?:play|watch|choose|select) )?(?:the )?(?:(?:video|result)(?: number)? |number )?/, "");
	const ordinalWord = ordinals.indexOf(choice.replace(/ one$/, ""));
	if (ordinalWord >= 0) return ordinalWord + 1;
	const ordinal = choice.match(/^(\d+)(?:st|nd|rd|th)$/);
	return ordinal ? Number(ordinal[1]) : choiceHomophones.get(choice) ?? spokenNumber(choice);
}

function withoutYouTubeSuffix (phrase) {
	return phrase.replace(/ (?:on|in) (?:the )?you ?tube$/, "");
}

function volumeCommand (phrase) {
	const amount = (text) => {
		const number = text.replace(/ percent$/, "");
		const value = number === "one hundred" ? 100 : spokenNumber(number);
		return value !== null && value <= 100 ? value : null;
	};
	const set = phrase.match(/^(?:set (?:the )?volume(?: to)?|volume to) (.+)$/);
	if (set) {
		const value = amount(set[1]);
		return value === null ? null : { action: "WORKOUT_VOLUME_SET", value };
	}
	for (const action of ["WORKOUT_VOLUME_UP", "WORKOUT_VOLUME_DOWN"]) {
		const prefix = fixedPhrases.get(action).find((alias) => phrase.startsWith(`${alias} `));
		if (!prefix) continue;
		const value = amount(phrase.slice(prefix.length + 1).replace(/^by /, ""));
		if (value > 0) return { action, value };
	}
	return null;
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
	if (action === "SEARCH_CURRENT_SITE") {
		const site = value.match(/^(.+?)\s+(?:on|in)\s+(you\s*tube|google)[.!?]*$/i);
		if (site) return { action: /^g/i.test(site[2]) ? "SEARCH_GOOGLE" : "SEARCH_YOUTUBE", value: site[1] };
	}
	const query = action === "PLAY_YOUTUBE" ? value.replace(/\s+on\s+you\s*tube[.!?]*$/i, "").trim() : value;
	if (action === "PLAY_YOUTUBE" && /^(?:result(?:\s+number)?|number)\s+\w+[.!?]*$/i.test(query)) return null;
	return query || ["SEARCH_CURRENT_SITE", "TYPE_TEXT", "ADD_EVENT", "MOVE_EVENT", "REMOVE_EVENT"].includes(action) ? { action, value: query } : null;
}

function matchCommand (transcript, words = [], minimumConfidence = MIN_ACTION_CONFIDENCE) {
	if (transcript.includes("[unk]")) return null;
	const request = commandRequest(transcript);
	if (negation.test(request)) return null;
	const phrase = normalizeSpeech(request).replace(/ please$/, "").replace(/\bwork out\b/g, "workout")
		.replace(/\bwhats\b/g, "what s");
	const mediaPhrase = withoutYouTubeSuffix(phrase).replace(/\b(?:the )?(?:you ?tube|video|workout) volume\b/g, "the volume");
	const simpleVolume = mediaPhrase.replace(/ (?:a little(?: bit)?|a bit)$/, "");
	const spokenVerb = words.find((entry) => entry.word === phrase.split(" ")[0]);
	if (spokenVerb && spokenVerb.conf < minimumConfidence) return null;
	const profile = normalizedProfileSwitchPhrases.get(phrase.replace(/ (dylan|dillon)s profile$/, " $1 s profile"));
	if (profile) return { action: "SWITCH_HOME_PROFILE", value: profile };
	for (const [action, phrases] of [...fixedPhrases, ...localPhrases]) {
		if (phrases.includes(phrase)
			|| (mediaContextActions.has(action) && phrases.includes(mediaPhrase))
			|| (Object.hasOwn(volumeActions, action) && phrases.includes(simpleVolume))) return action;
	}
	const volume = volumeCommand(mediaPhrase);
	if (volume) return volume;
	const number = /^(?:play|watch|choose|select) /.test(phrase) && choiceNumber(phrase);
	if (number > 0) return { action: "PLAY_YOUTUBE_RESULT", value: number };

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

function helpExample (action, resultNumber = 2) {
	if (action === "PLAY_YOUTUBE_RESULT") return `play number ${numbers[resultNumber] ?? resultNumber}`;
	if (action === "WORKOUT_VOLUME_SET") return "set the volume to fifty percent";
	if (action === "CALENDAR_DAY") return "what’s on Friday?";
	return fixedPhrases.get(action)?.[0] ?? localPhrases.get(action)?.[0]?.replace(/what s /, "what’s ").replace(/how s /, "how’s ")
		?? dictationCommands.find((entry) => entry.action === action)?.example
		?? legacyHelp.get(action);
}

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

function interpretUtterance ({ text, result, dictation, dictationWords }) {
	if (dictation === undefined) {
		const constrained = text ? matchCommand(text, result) : null;
		const help = constrained === "HELP" && normalizeSpeech(text) === standaloneHelp;
		return { command: legacyHelp.has(constrained) || help ? constrained : null };
	}
	const request = spokenRequest(dictation);
	if (negation.test(commandRequest(request))) return { command: null };
	const localCommand = localOnlyPhrases.get(request.toLowerCase().replace(/\bmagicmirror\b/g, "magic mirror").replace(/[.!?]+$/, ""));
	if (localCommand) return { command: localCommand };
	// The closed grammar can recover the assistant wake command without sending it to Ollama.
	if (/^(?:phone|found) (?:a )?friend$/i.test(request) && text && spokenRequest(text) === "phone a friend"
		&& result?.find(({ word }) => word === "phone")?.conf >= MIN_ACTION_CONFIDENCE) {
		return { command: "PHONE_A_FRIEND" };
	}

	// An explicit wake lets the constrained decoder accept a less certain command.
	const constrained = text ? matchCommand(text, result, 0.65) : null;
	const fixed = fixedActions.includes(constrained) || localPhrases.has(constrained) || ["PLAY_YOUTUBE_RESULT", "SWITCH_HOME_PROFILE"].includes(constrained?.action);
	let command = matchCommand(request);
	// Treat a bare “search…” as a fallback when the grammar heard a more specific prefix.
	if (command?.action === "SEARCH_CURRENT_SITE" && matchDictationPrefix(commandRequest(request))?.prefix.toLowerCase() === "search") {
		command = recoverDictatedArgument(text, result, dictationWords, 2) ?? command;
	}
	command ??= fixed ? constrained : recoverDictatedArgument(text, result, dictationWords);
	return { command, request };
}

module.exports = { choiceNumber, commandGrammar, fastCalendarCommands, fixedActions, helpExample, interpretUtterance, matchCommand, normalizeSpeech, spokenNumber, volumeActions, wakePhrases };
