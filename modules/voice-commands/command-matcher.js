const MIN_ACTION_CONFIDENCE = 0.8;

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

const commandGrammar = ["[unk]", "hey mirror", "please", "show me", "start me"];
for (const [target, targetActions] of Object.entries(actions)) {
	const verbs = Object.values(targetActions).flat();
	for (const verb of verbs) {
		for (const name of spokenTargets[target]) {
			commandGrammar.push(`${verb} ${name}`, `${verb} my ${name}`, `${verb} the ${name}`);
		}
	}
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

function matchCommand (transcript, words = []) {
	const phrase = transcript.toLowerCase()
		.replace(/[^a-z]+/g, " ")
		.trim()
		.replace(/^hey mirror /, "")
		.replace(/^please | please$/g, "")
		.replace(/\bwork out\b/g, "workout");
	const match = phrase.match(/^([a-z]+) (?:me )?(?:(?:my|the) )?([a-z]+)$/);
	if (!match) return null;

	const [, verb, word] = match;
	const spokenVerb = words.find((entry) => entry.word === verb);
	if (spokenVerb && spokenVerb.conf < MIN_ACTION_CONFIDENCE) return null;

	const correctedWord = word === "colander" ? "calendar" : word;
	const target = Object.keys(actions).find((name) => isWithinOneEdit(correctedWord, name));
	if (!target) return null;
	return Object.entries(actions[target]).find(([, verbs]) => verbs.includes(verb))?.[0] ?? null;
}

module.exports = { commandGrammar, matchCommand };
