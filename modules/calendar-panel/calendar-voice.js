const { sign } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const moment = require("moment-timezone");
const { dayKey, eventsForDay, startOfDay } = require("./calendar-utils.js");
const { choiceNumber, normalizeSpeech, spokenNumber } = require("../voice-commands/command-matcher.js");

const weekdays = "sunday monday tuesday wednesday thursday friday saturday".split(" ");
const dayPattern = new RegExp(`\\b(?:on )?(today|tomorrow|(?:the )?day after tomorrow|(?:(?:this|next) )?(?:${weekdays.join("|")}))$`, "i");
const affirmations = new Set(["yes", "confirm", "yes please", "go ahead", "that s right", "that is right", "yes that s right"]);
const keyPath = join(homedir(), ".config", "magicmirror", "calendar-service-account.json");
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendars.readonly";

function googleCalendarId (config = global.config, override = process.env.MM_GOOGLE_CALENDAR_ID) {
	if (override?.trim()) return override.trim();
	const ids = new Set();
	for (const module of config?.modules ?? []) {
		if (module.module !== "calendar" || module.disabled) continue;
		for (const feed of module.config?.calendars ?? []) {
			const url = URL.parse(feed.url);
			if (url?.host !== "calendar.google.com" || !["https:", "http:", "webcal:"].includes(url.protocol) || url.username || url.password) continue;
			const id = url.pathname.match(/^\/calendar\/ical\/([^/]+)\/(?:public|private-[^/]+)\/basic\.ics$/)?.[1];
			if (!id) continue;
			try {
				ids.add(decodeURIComponent(id));
			} catch {
				// The existing display can still read its feed if the ID cannot be inferred.
			}
		}
	}
	return ids.size === 1 ? ids.values().next().value : null;
}

function calendarEditingConfigured () {
	return existsSync(keyPath) && Boolean(googleCalendarId());
}

async function googleRequest (url, options, signal) {
	const timeout = AbortSignal.timeout(8000);
	const response = await fetch(url, {
		...options,
		redirect: "error",
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout
	});
	if (!response.ok) throw Object.assign(new Error(`Google Calendar returned HTTP ${response.status}`), { status: response.status });
	return response.status === 204 ? null : response.json();
}

async function openGoogleCalendar (signal, calendarId = googleCalendarId()) {
	if (!calendarId || !existsSync(keyPath)) return null;
	let key;
	try {
		key = JSON.parse(readFileSync(keyPath, "utf8"));
	} catch {
		throw new Error("Could not read the calendar service account key");
	}
	if (key?.type !== "service_account" || typeof key.client_email !== "string" || typeof key.private_key !== "string") {
		throw new Error("The calendar key must be a Google Cloud service account JSON key.");
	}
	const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const issued = Math.floor(Date.now() / 1000);
	const claim = [
		encode({ alg: "RS256", typ: "JWT", kid: key.private_key_id }),
		encode({ iss: key.client_email, scope, aud: tokenUrl, iat: issued, exp: issued + 600 })
	].join(".");
	let assertion;
	try {
		assertion = `${claim}.${sign("RSA-SHA256", Buffer.from(claim), key.private_key).toString("base64url")}`;
	} catch {
		throw new Error("The calendar service account key has an invalid private key.");
	}
	const { access_token: token } = await googleRequest(tokenUrl, {
		method: "POST",
		body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
	}, signal);
	const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}`;
	const request = (path, activeSignal, options = {}) => googleRequest(base + path, {
		...options,
		headers: { Authorization: `Bearer ${token}`, ...options.headers }
	}, activeSignal);
	const calendar = await request("", signal);
	if (!calendar.summary || !moment.tz.zone(calendar.timeZone)) throw new Error("Google did not return a calendar name and time zone");
	return {
		name: calendar.summary,
		zone: calendar.timeZone,
		async accessRole (activeSignal) {
			const { accessRole } = await request("/events?maxResults=1&fields=accessRole", activeSignal);
			return accessRole;
		},
		async list (day, activeSignal) {
			const query = new URLSearchParams({
				singleEvents: "true",
				orderBy: "startTime",
				timeMin: day.toISOString(),
				timeMax: day.clone().add(1, "day").toISOString()
			});
			const events = [];
			let pageToken;
			do {
				if (pageToken) query.set("pageToken", pageToken);
				const page = await request(`/events?${query}`, activeSignal);
				events.push(...(page.items ?? []));
				pageToken = page.nextPageToken;
			} while (pageToken);
			return events;
		},
		add: (title, start, activeSignal) => request("/events", activeSignal, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				summary: title,
				start: { dateTime: start.format(), timeZone: calendar.timeZone },
				end: { dateTime: start.clone().add(1, "hour").format(), timeZone: calendar.timeZone }
			})
		}),
		remove: (event, activeSignal) => request(`/events/${encodeURIComponent(event.id)}`, activeSignal, {
			method: "DELETE",
			headers: { "If-Match": event.etag }
		})
	};
}

async function checkGoogleCalendar (config) {
	const calendarId = googleCalendarId(config);
	if (!calendarId) throw new Error("Could not identify one Google Calendar feed. Set MM_GOOGLE_CALENDAR_ID to the writable calendar’s ID.");
	const calendar = await openGoogleCalendar(undefined, calendarId);
	if (!calendar) throw new Error("Install the service account JSON key at ~/.config/magicmirror/calendar-service-account.json.");
	const role = await calendar.accessRole();
	if (!["writer", "owner", "writerWithoutPrivateAccess"].includes(role)) {
		throw new Error("Share the calendar with the service account using Make changes to events.");
	}
	return { name: calendar.name, role };
}

function parseDay (value, zone, now = Date.now()) {
	const day = (zone ? moment.tz(now, zone) : moment(now)).startOf("day");
	const phrase = normalizeSpeech(value).replace(/^on /, "");
	if (phrase === "today") return day;
	if (phrase === "tomorrow") return day.add(1, "day");
	if (phrase.endsWith("day after tomorrow")) return day.add(2, "days");
	const weekday = weekdays.indexOf(phrase.replace(/^(?:this|next) /, ""));
	if (weekday < 0) return null;
	const offset = (weekday - day.day() + 7) % 7;
	return day.add(offset || (phrase.startsWith("next ") ? 7 : 0), "day");
}

function calendarDayRequest (value) {
	const phrase = normalizeSpeech(value)
		.replace(/^whats /, "what s ")
		.replace(/^(?:what(?: s| is)? on(?: (?:my|the) calendar)?|what do i have|do i have anything(?: on)?|anything on|am i free(?: on)?|(?:what|how) about|(?:show|read) (?:me )?(?:(?:my|the) )?(?:calendar|schedule)(?: for)?|(?:calendar|schedule|events)(?: for)?) /, "")
		.replace(/ (?:on (?:my|the) calendar|please)$/, "");
	const day = phrase.match(dayPattern);
	return day?.index === 0 ? day[1] : null;
}

function parseMeridiem (period) {
	const text = normalizeSpeech(period).replace(/^the /, "").replace(/ one$/, "");
	if (["am", "a m", "morning", "in the morning", "this morning"].includes(text)) return "a";
	if (["pm", "p m", "afternoon", "evening", "night", "tonight", "in the afternoon", "in the evening", "at night", "this afternoon", "this evening"].includes(text)) return "p";
	return null;
}

function parseTime (value) {
	const raw = normalizeSpeech(value).replace(/^(?:the one )?(?:at|around|about) /, "");
	const period = raw.match(/([ap] ?m|(?: in the| this)? (?:morning|afternoon|evening)| at night| tonight)$/);
	const meridiem = period && parseMeridiem(period[0]);
	const text = (period ? raw.slice(0, period.index) : raw).trim().replace(/ o clock$/, "");
	if (text === "noon" || text === "midnight") return { hour: text === "noon" ? 12 : 0, minute: 0, meridiem: "24h" };
	let hour = spokenNumber(text);
	let minute = 0;
	if (hour === null) {
		const parts = text.split(" ");
		hour = spokenNumber(parts.shift());
		minute = spokenNumber(parts.join(" ").replace(/^(?:oh|o|zero) /, ""));
	}
	if (hour === null || minute === null || hour > 23 || minute > 59 || (meridiem && (hour < 1 || hour > 12))) return null;
	return { hour, minute, meridiem: meridiem ?? ((hour > 12 || hour === 0) ? "24h" : null) };
}

function splitEventRequest (request, zone) {
	let title = request.trim().replace(/[,.!?]+$/, "").replace(/\s+(?:please|instead)$/i, "").trim();
	let time;
	const timeMarkers = [...title.matchAll(/\b(?:at|around) /gi)].reverse();
	for (const at of timeMarkers) {
		const value = title.slice(at.index + at[0].length);
		const suffix = value.match(dayPattern);
		time = parseTime(suffix ? value.slice(0, suffix.index).trim() : value);
		const before = title.slice(0, at.index).trim();
		if (time || before.match(dayPattern)) {
			title = before + (suffix ? ` ${suffix[0]}` : "");
			break;
		}
	}
	const match = title.match(dayPattern);
	return {
		title: (match ? title.slice(0, match.index) : title).replace(/^(?:called|named|titled)\s+/i, "").trim(),
		day: match ? parseDay(match[1], zone) : null,
		time
	};
}

function hoursFor ({ hour, meridiem }) {
	if (meridiem === "24h") return [hour];
	const am = hour % 12;
	return meridiem ? [meridiem === "a" ? am : am + 12] : [am, am + 12];
}

function matchingEvents (events, title, time, zone) {
	const query = normalizeSpeech(title);
	return events.filter((event) => {
		if (!event.id || !event.etag || event.status === "cancelled" || event.recurrence?.length
			|| !normalizeSpeech(event.summary ?? "").includes(query)) return false;
		if (!time) return true;
		const start = moment.tz(event.start?.dateTime, zone);
		return Boolean(event.start?.dateTime && hoursFor(time).includes(start.hours()) && time.minute === start.minutes());
	});
}

function eventLabel (event, zone) {
	const start = moment.tz(event.start.dateTime ?? event.start.date, zone);
	const date = start.format(event.start.dateTime ? "dddd, MMMM D, [at] h:mm A" : "dddd, MMMM D [all day]");
	return `${event.summary}, ${date}`;
}

async function editEvent (action, value, { ask, reply, commit, refresh }, signal, calendar) {
	calendar ??= await openGoogleCalendar(signal);
	if (signal.aborted) return;
	if (!calendar) return reply("Calendar editing is off. Set up a writable Google calendar first.", signal);
	const adding = action === "ADD_EVENT";

	const confirming = adding ? /^(?:yes )?save(?: it| the event)?$/ : /^(?:yes )?(?:remove|delete)(?: it| the event| that one)?$/;
	const confirm = (label, operation, draft, retry, currentSignal, hint = "") => ask(hint ? `${hint} ${label}` : label, async (answer, activeSignal) => {
		const phrase = normalizeSpeech(answer);
		if (/^(?:no(?: thank(?:s| you))?|never mind|don t (?:save|remove|delete)(?: it| the event| that one)?)$/.test(phrase)) {
			return reply("Cancelled.", activeSignal);
		}
		if (!affirmations.has(phrase) && !confirming.test(phrase)) {
			const revised = correctDraft(answer, draft, activeSignal);
			if (revised) return revised;
			return confirm(label, operation, draft, retry, activeSignal, `Say yes to ${adding ? "save" : "remove"} it, or tell me what to change.`);
		}
		if (activeSignal.aborted) return;
		try {
			await commit(operation);
		} catch {
			return reply("I couldn’t confirm the change. Check Google Calendar.", activeSignal);
		}
		refresh();
		return reply(adding ? "Event saved." : "Event removed.", activeSignal, true);
	}, currentSignal, retry);

	const remove = (event, draft, retry, activeSignal) => confirm(
		`Remove ${eventLabel(event, calendar.zone)} from ${calendar.name}?`,
		() => calendar.remove(event),
		draft,
		retry,
		activeSignal
	);
	const choose = (events, draft, activeSignal) => {
		const labels = events.map((event, index) => `${index + 1}, ${eventLabel(event, calendar.zone)}${event.location ? `, ${event.location}` : ""}`);
		const retry = (nextSignal) => choose(events, draft, nextSignal);
		return ask(`Which one? ${labels.join(". ")}.`, async (answer, nextSignal) => {
			const event = events[choiceNumber(answer) - 1];
			if (event) return remove(event, draft, retry, nextSignal);
			const time = parseTime(answer);
			const period = parseMeridiem(answer);
			const narrowed = time ? matchingEvents(events, draft.title, time, calendar.zone) : period
				? events.filter(({ start }) => start?.dateTime && (moment.tz(start.dateTime, calendar.zone).hours() < 12 ? "a" : "p") === period)
				: [];
			if (narrowed.length === 1) return remove(narrowed[0], draft, retry, nextSignal);
			if (narrowed.length > 1 && narrowed.length < events.length) return choose(narrowed, draft, nextSignal);
			return retry(nextSignal);
		}, activeSignal);
	};

	const askDetails = async (field, draft, activeSignal, question) => {
		return ask(question ?? { title: "What is the event called?", day: "What day?", time: "What time?" }[field], (answer, nextSignal) => {
			const update = splitEventRequest(answer, calendar.zone);
			return details({
				title: field === "title" ? update.title : draft.title,
				day: update.day ?? (field === "day" ? null : draft.day),
				time: update.time ?? (field === "time" ? parseTime(answer) : draft.time)
			}, nextSignal);
		}, activeSignal);
	};

	const correctDraft = (answer, draft, activeSignal) => {
		const request = answer.replace(/^(?:(?:no|actually|wait)[, ]+)+/i, "").replace(/\s+instead[.!?]*$/i, "").trim();
		const change = request.match(/^(?:change|correct) (?:the )?(name|title|date|day|time)[.!?]*$/i);
		if (change) {
			const field = { name: "title", title: "title", date: "day", day: "day", time: "time" }[change[1].toLowerCase()];
			return askDetails(field, draft, activeSignal);
		}
		const renamed = request.match(/^(?:call it|(?:change (?:the )?)?(?:title|name) to) (.+)$/i);
		if (renamed) return details({ ...draft, title: renamed[1].trim() }, activeSignal);
		const updateRequest = request.replace(/^(?:make it|move it to|change (?:the )?(?:day|date|time) to|set it for) /i, "");
		const { day, time } = splitEventRequest(updateRequest, calendar.zone);
		const updatedTime = time ?? parseTime(updateRequest);
		if (day || updatedTime) return details({ ...draft, day: day ?? draft.day, time: updatedTime ?? draft.time }, activeSignal);
		return null;
	};

	const details = async (draft, activeSignal) => {
		const { title, day, time } = draft;
		if (!normalizeSpeech(title)) return askDetails("title", draft, activeSignal);
		if (!day) return askDetails("day", draft, activeSignal);
		if (adding) {
			if (!time) return askDetails("time", draft, activeSignal);
			if (!time.meridiem) return ask("A.M. or P.M.?", (answer, nextSignal) => {
				const meridiem = parseMeridiem(answer);
				if (meridiem) return details({ ...draft, time: { ...time, meridiem } }, nextSignal);
				return correctDraft(answer, draft, nextSignal) ?? details(draft, nextSignal);
			}, activeSignal);
			const hour = hoursFor(time)[0];
			const start = day.clone().hours(hour).minutes(time.minute);
			if (start.hours() !== hour) return askDetails("time", draft, activeSignal, "That time is skipped by the clock change. What time?");
			return confirm(`Save ${title} on ${calendar.name}, ${start.format("dddd, MMMM D, [at] h:mm A")}, for one hour?`,
				() => calendar.add(title, start), draft, (nextSignal) => askDetails("time", draft, nextSignal), activeSignal);
		}

		const matches = matchingEvents(await calendar.list(day, activeSignal), title, time, calendar.zone);
		if (activeSignal.aborted) return;
		if (!matches.length) {
			const retry = (nextSignal) => askDetails("day", draft, nextSignal);
			return ask(`I found no match on ${calendar.name}. Say another day or tell me what to change.`,
				(answer, nextSignal) => correctDraft(answer, draft, nextSignal) ?? retry(nextSignal), activeSignal, retry);
		}
		if (matches.length === 1) return remove(matches[0], draft, (nextSignal) => askDetails("day", draft, nextSignal), activeSignal);
		if (matches.length <= 4) return choose(matches, draft, activeSignal);
		return askDetails("time", draft, activeSignal, "I found several matches. What time is the event?");
	};
	return details(splitEventRequest(value, calendar.zone), signal);
}

function calendarAnswer (events, target = "next", now = new Date()) {
	if (!events) return "The calendar is still loading.";
	const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
	const dateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
	const eventLabelForDay = (event, day) => {
		if (event.fullDay) return `${event.title}, all day`;
		if (event.start < startOfDay(day).getTime()) return `${event.title} continues`;
		return `${event.title} at ${timeFormat.format(event.start)}`;
	};
	if (!target || target === "next") {
		const next = events.find(({ start }) => start >= now.getTime());
		if (!next) return "No upcoming events are on the calendar.";
		const day = new Date(next.start);
		const date = dayKey(day) === dayKey(now) ? "today" : dateFormat.format(day);
		return `Next is ${eventLabelForDay(next, day)}, ${date}.`;
	}
	const requested = target === true ? "tomorrow" : calendarDayRequest(target);
	if (!requested) return "Which day should I check?";
	const day = parseDay(requested, null, now.getTime()).toDate();
	const when = ["today", "tomorrow"].includes(requested) ? requested : dateFormat.format(day);
	const scheduled = eventsForDay(events, day);
	if (!scheduled.length) return `There are no events ${when}.`;
	const titles = scheduled.slice(0, 3).map((event) => eventLabelForDay(event, day));
	if (scheduled.length > 3) titles.push(`There are ${scheduled.length - 3} more`);
	return `${when[0].toUpperCase() + when.slice(1)}, ${titles.join(". ")}.`;
}

module.exports = { calendarAnswer, calendarDayRequest, calendarEditingConfigured, checkGoogleCalendar, editEvent, googleCalendarId };
