const { convert } = require("html-to-text");
const { fixedActions } = require("./command-matcher.js");

const MAX_REQUEST_LENGTH = 300;
const ollamaInstructions = [
	"Classify a MagicMirror voice request. Return a JSON object with an action.",
	`Use only these actions for exact intents: ${fixedActions.join(", ")}.`,
	"REWIND_WORKOUT and ADVANCE_WORKOUT each move exactly 30 seconds.",
	"SEARCH_YOUTUBE takes a string value copied from the requested search terms.",
	"PLAY_SAVED_WORKOUT takes a string value with the requested saved workout name.",
	"PLAY_YOUTUBE_RESULT takes an integer value from 1 to 3 for the displayed result.",
	"Use NONE for unrelated, ambiguous, negative, or unsupported requests. Never provide URLs or IDs."
].join(" ");

async function askOllama (request, url, model, signal) {
	if (!request || request.length > MAX_REQUEST_LENGTH || !url || !model) return null;
	try {
		const endpoint = new URL("/api/generate", url);
		if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") return null;
		const response = await fetch(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model,
				system: ollamaInstructions,
				prompt: request,
				format: "json",
				stream: false,
				think: false,
				options: { temperature: 0, num_predict: 128 }
			}),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
		});
		if (!response.ok) return null;
		const { action, value } = JSON.parse((await response.json()).response);
		if (fixedActions.includes(action)) return action;
		if (action === "PLAY_YOUTUBE_RESULT" && Number.isInteger(value) && value >= 1 && value <= 3) {
			return { action, value };
		}
		if ((action === "SEARCH_YOUTUBE" || action === "PLAY_SAVED_WORKOUT")
			&& typeof value === "string" && value.trim() && value.length <= MAX_REQUEST_LENGTH) {
			return { action, value: value.trim() };
		}
	} catch {
		// The mirror can carry on when Ollama is unreachable or returns malformed output.
	}
	return null;
}

function youtubePage (query) {
	const page = new URL(query ? "https://www.youtube.com/results" : "https://www.youtube.com/");
	if (query) page.searchParams.set("search_query", query);
	return page;
}

async function searchYouTube (query, apiKey, signal) {
	if (!apiKey) return [];
	const endpoint = new URL("https://www.googleapis.com/youtube/v3/search");
	endpoint.search = new URLSearchParams({
		part: "snippet",
		type: "video",
		videoEmbeddable: "true",
		videoSyndicated: "true",
		maxResults: "3",
		q: query,
		key: apiKey
	});
	try {
		const response = await fetch(endpoint, {
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(4000)])
		});
		if (!response.ok) return [];
		const { items } = await response.json();
		if (!Array.isArray(items)) return [];
		const results = [];
		for (const item of items) {
			const id = item?.id?.videoId;
			const title = item?.snippet?.title;
			if (typeof id !== "string" || !/^[\w-]{11}$/.test(id) || typeof title !== "string" || !title.trim()) continue;
			results.push({ id, title: convert(title, { wordwrap: false }) });
			if (results.length === 3) break;
		}
		return results;
	} catch {
		return [];
	}
}

module.exports = { askOllama, searchYouTube, youtubePage };
