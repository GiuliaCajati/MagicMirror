const { sign } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const moment = require("moment-timezone");
const { dayKey, eventsForDay, startOfDay } = require("./calendar-utils.js");
const { getGoogleCalendarAccessToken, googleCalendarOAuthConfigured, googleCalendarOAuthSelected, loadGoogleCalendarSelection } = require("./google-calendar-oauth.js");
const { choiceNumber, normalizeSpeech, spokenNumber } = require("../voice-commands/command-matcher.js");

const calendarZone = "America/New_York";
const weekdays = "sunday monday tuesday wednesday thursday friday saturday".split(" ");
const dayWords = `(?:the )?day after tomorrow|today|tomorrow|(?:(?:this|next) )?(?:${weekdays.join("|")})`;
const relativeDay = new RegExp(`^(?:${dayWords})$`, "i");
const possessiveDay = new RegExp(`^(${dayWords})(?:['’]s| s|s)\\s+`, "i");
const monthNames = "January February March April May June July August September October November December".split(" ");
const months = new Map(monthNames.flatMap((name, index) => [[name.toLowerCase(), index], [name.slice(0, 3).toLowerCase(), index]]));
const firstOrdinals = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ");
const ordinals = [...firstOrdinals, ...firstOrdinals.slice(0, 9).map((word) => `twenty ${word}`), "thirtieth", "thirty first"];
const datePrompt = "What date? Say tomorrow, a weekday, or a month and day like December third.";
const affirmations = new Set(["yes", "confirm", "yes please", "go ahead", "that s right", "that is right", "yes that s right"]);
const writableRoles = ["writer", "owner", "writerWithoutPrivateAccess"];
const calendarInfo = "/events?maxResults=1&fields=summary,timeZone,accessRole";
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
	if (googleCalendarOAuthSelected()) return googleCalendarOAuthConfigured();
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

async function serviceAccountAccessToken (signal) {
	if (!existsSync(keyPath)) return null;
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
	return token;
}

async function openGoogleCalendar (signal, fallbackId = googleCalendarId()) {
	const oauth = googleCalendarOAuthSelected();
	const selection = oauth ? loadGoogleCalendarSelection() : null;
	const calendarId = oauth ? selection?.calendarId : fallbackId;
	if (!calendarId) return null;
	const serviceToken = oauth ? null : await serviceAccountAccessToken(signal);
	if (!oauth && !serviceToken) return null;
	const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}`;
	const request = async (path, activeSignal, options = {}) => {
		const token = serviceToken ?? await getGoogleCalendarAccessToken(activeSignal, selection);
		return googleRequest(base + path, {
			...options,
			headers: { Authorization: `Bearer ${token}`, ...options.headers }
		}, activeSignal);
	};
	const calendar = await request(oauth ? calendarInfo : "", signal);
	if (!calendar.summary) throw new Error("Google did not return a calendar name");
	if (oauth && !writableRoles.includes(calendar.accessRole)) throw new Error("Google did not grant write access to the selected calendar");
	const timeFields = (start, end) => ({
		start: { dateTime: start.format(), timeZone: calendarZone },
		end: { dateTime: end.format(), timeZone: calendarZone }
	});
	return {
		name: calendar.summary,
		zone: calendarZone,
		async accessRole (activeSignal) {
			return calendar.accessRole ?? (await request(calendarInfo, activeSignal)).accessRole;
		},
		async list (day, activeSignal) {
			const query = new URLSearchParams({
				singleEvents: "true",
				orderBy: "startTime",
				timeZone: calendarZone,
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
		add: (title, start, end, activeSignal) => request("/events", activeSignal, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ summary: title, ...timeFields(start, end) })
		}),
		move: (event, start, end, activeSignal) => request(`/events/${encodeURIComponent(event.id)}`, activeSignal, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", "If-Match": event.etag },
			body: JSON.stringify(timeFields(start, end))
		}),
		remove: (event, activeSignal) => request(`/events/${encodeURIComponent(event.id)}`, activeSignal, {
			method: "DELETE",
			headers: { "If-Match": event.etag }
		})
	};
}

async function checkGoogleCalendar (config) {
	const oauth = googleCalendarOAuthSelected();
	const calendarId = oauth ? null : googleCalendarId(config);
	if (!oauth && !calendarId) throw new Error("Run node --run calendar:authorize to select a writable Google Calendar.");
	const calendar = await openGoogleCalendar(undefined, calendarId);
	if (!calendar && oauth) throw new Error("The Pi has no saved Google Calendar refresh token. Run node --run calendar:authorize and check the result in Chromium.");
	if (!calendar) throw new Error("Run node --run calendar:authorize on the Pi desktop to authorize calendar editing.");
	const role = await calendar.accessRole();
	if (!writableRoles.includes(role)) throw new Error("Google did not grant write access to the selected calendar");
	return { name: calendar.name, role };
}

function normalizeDateSpeech (value) {
	return normalizeSpeech(value.replace(/\//g, " slash ").replace(/(?<=\d)\s*-\s*(?=\d)/g, " dash "));
}

function dateNumber (phrase) {
	const numeric = phrase.match(/^(\d{1,2})(?:st|nd|rd|th)?$/);
	if (numeric) return Number(numeric[1]);
	const ordinal = ordinals.indexOf(phrase);
	return ordinal >= 0 ? ordinal + 1 : spokenNumber(phrase);
}

function dateYear (phrase) {
	if (!phrase) return undefined;
	if (/^\d{4}$/.test(phrase)) return Number(phrase);
	const spoken = phrase.match(/^(nineteen|twenty|two thousand)(?: (?:and )?(.+))?$/);
	if (!spoken || (!spoken[2] && spoken[1] !== "two thousand")) return null;
	const end = spoken[2] ? spokenNumber(spoken[2].replace(/^(?:oh|o|zero) /, "")) : 0;
	if (end === null || end > 99) return null;
	return (spoken[1] === "nineteen" ? 1900 : 2000) + end;
}

function calendarDateParts (value) {
	const phrase = normalizeDateSpeech(value).replace(/^(?:on|for) /, "");
	if (relativeDay.test(phrase)) return { phrase };
	const parts = phrase.split(/ (?:slash|dash) /);
	if (parts.length > 1 && parts.length <= 3) {
		const iso = parts.length === 3 && /^\d{4}$/.test(parts[0]);
		const [month, day, year] = iso ? [parts[1], parts[2], parts[0]] : parts;
		const monthIndex = dateNumber(month);
		const date = dateNumber(day);
		const fullYear = dateYear(year);
		if (monthIndex !== null && date !== null && fullYear !== null) return { month: monthIndex - 1, date, year: fullYear };
	}
	const words = phrase.replace(/^the /, "").split(" ");
	const monthPosition = words.findIndex((word) => months.has(word));
	if (monthPosition < 0) return null;
	const month = months.get(words[monthPosition]);
	if (monthPosition > 0) {
		const date = dateNumber(words.slice(0, monthPosition).join(" ").replace(/ of$/, ""));
		const year = dateYear(words.slice(monthPosition + 1).join(" "));
		return date !== null && year !== null ? { month, date, year } : null;
	}
	const rest = words.slice(words[1] === "the" ? 2 : 1);
	for (const length of [2, 1]) {
		const date = dateNumber(rest.slice(0, length).join(" "));
		const year = dateYear(rest.slice(length).join(" "));
		if (date !== null && year !== null) return { month, date, year };
	}
	return null;
}

function resolveCalendarDay (value, zone = calendarZone, now = Date.now()) {
	if (typeof value !== "string") return null;
	const parts = calendarDateParts(value);
	if (!parts) return null;
	const day = (zone ? moment.tz(now, zone) : moment(now)).startOf("day");
	if (parts.phrase) {
		const { phrase } = parts;
		if (phrase === "today") return day;
		if (phrase === "tomorrow") return day.add(1, "day");
		if (phrase.endsWith("day after tomorrow")) return day.add(2, "days");
		const weekday = weekdays.indexOf(phrase.replace(/^(?:this|next) /, ""));
		const offset = (weekday - day.day() + 7) % 7;
		return day.add(offset || (phrase.startsWith("next ") ? 7 : 0), "day");
	}
	const { month, date, year } = parts;
	const buildDate = (selectedYear) => zone ? moment.tz([selectedYear, month, date], zone) : moment([selectedYear, month, date]);
	if (year !== undefined) {
		const explicit = buildDate(year);
		return year >= 1 && explicit.isValid() ? explicit : null;
	}
	if (!moment.utc([2000, month, date]).isValid()) return null;
	// A date without a year means the next occurrence, including February 29.
	for (let candidate = day.year(); candidate <= day.year() + 8; candidate++) {
		const explicit = buildDate(candidate);
		if (explicit.isSameOrAfter(day)) return explicit;
	}
	return null;
}

function calendarDateAtEnd (value) {
	for (const { index } of value.matchAll(/\S+/g)) {
		const text = value.slice(index);
		if (calendarDateParts(text)) return { index, text };
		const fragment = /^on /i.test(text) && calendarDateFragment(text);
		if (fragment) return { index, text, fragment };
	}
	return null;
}

function calendarDateFragment (value) {
	const phrase = normalizeDateSpeech(value).replace(/^(?:on |for )?(?:the )?/, "");
	if (months.has(phrase)) return { month: months.get(phrase) };
	const number = dateNumber(phrase);
	return number >= 1 && number <= 31 ? { number } : null;
}

function calendarDayRequest (value) {
	const phrase = normalizeDateSpeech(value)
		.replace(/^whats /, "what s ")
		.replace(/^(?:what(?: s| is)? on(?: (?:my|the) calendar)?|what do i have|do i have anything(?: on)?|anything on|am i free(?: on)?|(?:what|how) about|(?:show|read) (?:me )?(?:(?:my|the) )?(?:calendar|schedule)(?: for)?|(?:calendar|schedule|events)(?: for)?) /, "")
		.replace(/ (?:on (?:my|the) calendar|please)$/, "");
	return resolveCalendarDay(phrase) ? phrase.replace(/^(?:on|for) /, "") : null;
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

function parseRange (value) {
	const range = value.match(/^(?:from )?(.+?)\s+(?:to|until|through)\s+(.+)$/i);
	return range && { time: parseTime(range[1]), endTime: parseTime(range[2]), hasEndTime: true };
}

function cleanRequest (request) {
	return request.trim().replace(/[,.!?]+$/, "").replace(/\s+(?:please|instead)$/i, "").trim();
}

function splitEventRequest (request, zone) {
	let title = cleanRequest(request);
	const leadingDate = title.match(possessiveDay);
	if (leadingDate) title = title.slice(leadingDate[0].length);
	let timing = {};
	const timeMarkers = [...title.matchAll(/\b(at|around|from) /gi)].reverse();
	for (const at of timeMarkers) {
		const value = title.slice(at.index + at[0].length);
		const suffix = calendarDateAtEnd(value);
		const spokenTime = suffix ? value.slice(0, suffix.index).trim() : value;
		const range = at[1].toLowerCase() === "from" && parseRange(spokenTime);
		const time = range ? range.time : parseTime(spokenTime);
		const before = title.slice(0, at.index).trim();
		if (range || time || leadingDate || calendarDateAtEnd(before)) {
			timing = range || { time, hasEndTime: at[1].toLowerCase() === "from" };
			title = `${before}${suffix ? ` ${suffix.text}` : ""}`.trim();
			break;
		}
	}
	const lastDate = calendarDateAtEnd(title);
	const date = leadingDate?.[1] ?? lastDate?.text;
	const day = date ? resolveCalendarDay(date, zone) : null;
	return {
		title: (lastDate ? title.slice(0, lastDate.index) : title).replace(/^(?:called|named|titled)\s+/i, "").trim(),
		day,
		dateFragment: lastDate?.fragment,
		invalidDate: Boolean(date && !day && !lastDate?.fragment),
		...timing
	};
}

function splitMoveRequest (request, zone) {
	const text = cleanRequest(request);
	const parts = text.match(/^(.+)\s+to\s+(.+)$/i);
	const source = splitEventRequest(parts?.[1] ?? text.replace(/\s+to$/i, ""), zone);
	if (!parts) return source;
	const destination = splitEventRequest(parts[2], zone);
	return { ...source, targetDay: destination.day, targetTime: destination.time ?? parseTime(destination.title) };
}

function hoursFor ({ hour, meridiem }) {
	if (meridiem === "24h") return [hour];
	const am = hour % 12;
	return meridiem ? [meridiem === "a" ? am : am + 12] : [am, am + 12];
}

function inferRangePeriod (time, anchor, isEnd) {
	if (time.meridiem || !anchor?.meridiem) return time;
	const anchorTime = hoursFor(anchor)[0] * 60 + anchor.minute;
	const [am, pm] = hoursFor(time).map((hour) => {
		const difference = hour * 60 + time.minute - anchorTime;
		return ((isEnd ? difference : -difference) + 1440) % 1440;
	});
	return { ...time, meridiem: am < pm ? "a" : "p" };
}

function timeOnDay (day, time, zone) {
	const hour = hoursFor(time)[0];
	const result = moment.tz([day.year(), day.month(), day.date(), hour, time.minute], zone);
	return result.hour() === hour && result.minute() === time.minute ? result : null;
}

function dateAndTime (time) {
	const year = time.year() !== moment.tz(time.tz()).year() ? ", YYYY" : "";
	return time.format(`dddd, MMMM D${year}, [at] h:mm A`);
}

function timeRangeLabel (start, end) {
	return `${dateAndTime(start)} to ${end.isSame(start, "day") ? end.format("h:mm A") : dateAndTime(end)}`;
}

function eventTime (value, zone) {
	return value.dateTime ? moment.tz(value.dateTime, value.timeZone ?? zone).tz(zone) : moment.tz(value.date, zone);
}

function matchingEvents (events, title, time, zone) {
	const query = normalizeSpeech(title);
	return events.filter((event) => {
		if (!event.id || !event.etag || event.status === "cancelled" || event.recurrence?.length
			|| !normalizeSpeech(event.summary ?? "").includes(query)) return false;
		if (!time) return true;
		if (!event.start?.dateTime) return false;
		const start = eventTime(event.start, zone);
		return hoursFor(time).includes(start.hours()) && time.minute === start.minutes();
	});
}

function eventLabel (event, zone) {
	const start = eventTime(event.start, zone);
	const date = event.start.dateTime ? dateAndTime(start) : start.format("dddd, MMMM D [all day]");
	return `${event.summary}, ${date}`;
}

async function editEvent (action, value, { ask, reply, commit, refresh }, signal, calendar) {
	const authorize = "Authorize Google Calendar again on the Pi.";
	try {
		calendar ??= await openGoogleCalendar(signal);
	} catch (error) {
		if (error.code === "CALENDAR_OAUTH_REAUTHORIZE") return reply(authorize, signal);
		throw error;
	}
	if (signal.aborted) return;
	if (!calendar) return reply("Calendar editing is off. Authorize Google Calendar on the Pi.", signal);
	const adding = action === "ADD_EVENT";
	const moving = action === "MOVE_EVENT";
	const [verb, completed, words] = adding ? ["save", "saved", "save"] : moving ? ["move", "moved", "move|reschedule"] : ["remove", "removed", "remove|delete"];
	const confirming = new RegExp(`^(?:yes )?(?:${words})(?: it| the event| that one)?$`);
	const confirm = (label, operation, draft, retry, currentSignal, hint = "") => ask(hint ? `${hint} ${label}` : label, async (answer, activeSignal) => {
		const phrase = normalizeSpeech(answer);
		if (/^(?:no(?: thank(?:s| you))?|never mind|don t (?:save|remove|delete|move|reschedule)(?: it| the event| that one)?)$/.test(phrase)) {
			return reply("Cancelled.", activeSignal);
		}
		if (!affirmations.has(phrase) && !confirming.test(phrase)) {
			const revised = correctDraft(answer, draft, activeSignal, moving);
			if (revised) return revised;
			return confirm(label, operation, draft, retry, activeSignal, `Say yes to ${verb} it, or tell me what to change.`);
		}
		if (activeSignal.aborted) return;
		try {
			await commit(operation);
		} catch (error) {
			if (error.code === "CALENDAR_OAUTH_REAUTHORIZE") return reply(authorize, activeSignal);
			if (error.status === 412) return reply("That event changed in Google Calendar. Please ask again.", activeSignal);
			return reply("I couldn’t confirm the change. Check Google Calendar.", activeSignal);
		}
		refresh();
		return reply(`Event ${completed}.`, activeSignal, true);
	}, currentSignal, retry);

	const remove = (event, draft, retry, activeSignal) => confirm(
		`Remove ${eventLabel(event, calendar.zone)} from ${calendar.name}?`,
		() => calendar.remove(event),
		draft,
		retry,
		activeSignal
	);
	const move = (event, draft, retry, activeSignal) => {
		if (!event.start.dateTime || !event.end?.dateTime) return reply("That event has no start and end time to move.", activeSignal);
		const { targetDay, targetTime } = draft;
		const day = targetDay ?? draft.day;
		const askTime = (nextSignal, question = "What time should it move to?") => ask(question, (answer, responseSignal) => {
			const update = splitEventRequest(answer, calendar.zone);
			return move(event, { ...draft, targetDay: update.day ?? targetDay, targetTime: update.time ?? parseTime(update.title) }, retry, responseSignal);
		}, nextSignal, retry);
		if (!targetTime) return askTime(activeSignal);
		if (!targetTime.meridiem) return ask("A.M. or P.M.?", (answer, nextSignal) => {
			const meridiem = parseMeridiem(answer);
			if (meridiem) return move(event, { ...draft, targetTime: { ...targetTime, meridiem } }, retry, nextSignal);
			return correctDraft(answer, draft, nextSignal, true) ?? move(event, draft, retry, nextSignal);
		}, activeSignal, retry);
		const start = timeOnDay(day, targetTime, calendar.zone);
		if (!start) return askTime(activeSignal, "That time is skipped by the clock change. What time should it move to?");
		const duration = eventTime(event.end, calendar.zone).diff(eventTime(event.start, calendar.zone));
		if (!(duration > 0)) return reply("I couldn’t read the event’s original duration.", activeSignal);
		const end = start.clone().add(duration, "milliseconds");
		return confirm(`Move ${eventLabel(event, calendar.zone)} on ${calendar.name} to ${timeRangeLabel(start, end)}?`,
			() => calendar.move(event, start, end), draft, retry, activeSignal);
	};
	const pick = moving ? move : remove;

	const choose = (events, draft, activeSignal) => {
		const labels = events.map((event, index) => `${index + 1}, ${eventLabel(event, calendar.zone)}${event.location ? `, ${event.location}` : ""}`);
		const retry = (nextSignal) => choose(events, draft, nextSignal);
		return ask(`Which one? ${labels.join(". ")}.`, async (answer, nextSignal) => {
			const event = events[choiceNumber(answer) - 1];
			if (event) return pick(event, draft, retry, nextSignal);
			const time = parseTime(answer);
			const period = parseMeridiem(answer);
			const narrowed = time ? matchingEvents(events, draft.title, time, calendar.zone) : period
				? events.filter(({ start }) => start?.dateTime && (eventTime(start, calendar.zone).hours() < 12 ? "a" : "p") === period)
				: [];
			if (narrowed.length === 1) return pick(narrowed[0], draft, retry, nextSignal);
			if (narrowed.length > 1 && narrowed.length < events.length) return choose(narrowed, draft, nextSignal);
			return retry(nextSignal);
		}, activeSignal);
	};

	const askDetails = async (field, draft, activeSignal, question) => {
		const prompts = { title: "What is the event called?", day: moving ? `Which date is the event on now? ${datePrompt.replace("What date? ", "")}` : datePrompt, time: "What time?", endTime: "What time should it end?" };
		if (field === "day" && !question) {
			if (draft.invalidDate) question = `That date doesn’t exist. ${datePrompt}`;
			else if (draft.dateFragment?.month !== undefined) question = `Which day in ${monthNames[draft.dateFragment.month]}? Say the day number or the full date.`;
			else if (draft.dateFragment?.number) question = "Which month? Say a month like December or say the full date.";
		}
		return ask(question ?? prompts[field], (answer, nextSignal) => {
			const update = splitEventRequest(answer, calendar.zone);
			const range = adding && (update.hasEndTime ? update : field === "time" && parseRange(answer));
			const timing = {};
			if (range) {
				timing.time = range.time;
				timing.endTime = range.endTime;
				timing.hasEndTime = true;
			} else if (field === "endTime") {
				timing.endTime = update.time ?? parseTime(answer);
			} else {
				timing.time = update.time ?? (field === "time" ? parseTime(answer) : draft.time);
			}
			const updatedDraft = {
				...draft,
				...timing,
				title: field === "title" ? update.title : draft.title,
				day: update.day ?? (field === "day" ? null : draft.day),
				dateFragment: update.dateFragment ?? draft.dateFragment,
				invalidDate: update.invalidDate || (field !== "day" && draft.invalidDate)
			};
			if (field === "day" && !updatedDraft.day && !updatedDraft.invalidDate) {
				const fragment = update.dateFragment ?? calendarDateFragment(answer);
				if (!fragment) return askDetails("day", updatedDraft, nextSignal, `I couldn’t tell which date you meant. ${datePrompt}`);
				const { month, number } = { ...draft.dateFragment, ...fragment };
				if (month === undefined || number === undefined) return details({ ...updatedDraft, dateFragment: { month, number } }, nextSignal);
				updatedDraft.day = resolveCalendarDay(`${monthNames[month]} ${number}`, calendar.zone);
				updatedDraft.invalidDate = !updatedDraft.day;
				updatedDraft.dateFragment = undefined;
			}
			return details(updatedDraft, nextSignal);
		}, activeSignal);
	};

	const correctDraft = (answer, draft, activeSignal, movingTarget = false) => {
		const request = answer.replace(/^(?:(?:no|actually|wait)[, ]+)+/i, "").replace(/\s+instead[.!?]*$/i, "").trim();
		const change = request.match(/^(?:change|correct) (?:the )?(name|title|date|day|time)[.!?]*$/i);
		if (change && !movingTarget) {
			const field = { name: "title", title: "title", date: "day", day: "day", time: "time" }[change[1].toLowerCase()];
			return askDetails(field, draft, activeSignal);
		}
		const renamed = request.match(/^(?:call it|(?:change (?:the )?)?(?:title|name) to) (.+)$/i);
		if (renamed) return details({ ...draft, title: renamed[1].trim() }, activeSignal);
		const updateRequest = request.replace(/^(?:make it|move it to|change (?:the )?(?:day|date|time) to|set it for) /i, "");
		const update = splitEventRequest(updateRequest, calendar.zone);
		const range = adding && (update.hasEndTime ? update : parseRange(updateRequest));
		const { day } = update;
		const updatedTime = range ? range.time : update.time ?? parseTime(update.title);
		if (movingTarget && (day || updatedTime)) {
			return details({ ...draft, targetDay: day ?? draft.targetDay, targetTime: updatedTime ?? draft.targetTime }, activeSignal);
		}
		if (range && (range.time || range.endTime)) return details({ ...draft, day: day ?? draft.day, time: range.time, endTime: range.endTime, hasEndTime: true }, activeSignal);
		if (day || updatedTime) return details({ ...draft, day: day ?? draft.day, time: updatedTime ?? draft.time }, activeSignal);
		return null;
	};

	const details = async (draft, activeSignal) => {
		const { title, day, time, endTime, hasEndTime } = draft;
		if (!normalizeSpeech(title)) return askDetails("title", draft, activeSignal);
		if (!day) return askDetails("day", draft, activeSignal);
		if (adding) {
			if (!time) return askDetails("time", draft, activeSignal);
			const startTime = inferRangePeriod(time, endTime, false);
			if (!startTime.meridiem) return ask("A.M. or P.M.?", (answer, nextSignal) => {
				const meridiem = parseMeridiem(answer);
				if (meridiem) return details({ ...draft, time: { ...time, meridiem } }, nextSignal);
				return correctDraft(answer, draft, nextSignal) ?? details(draft, nextSignal);
			}, activeSignal);
			const start = timeOnDay(day, startTime, calendar.zone);
			if (!start) return askDetails("time", draft, activeSignal, "That time is skipped by the clock change. What time?");
			let end = start.clone().add(1, "hour");
			if (hasEndTime) {
				if (!endTime) return askDetails("endTime", draft, activeSignal);
				const finish = inferRangePeriod(endTime, startTime, true);
			const startMinute = start.hour() * 60 + start.minute();
			const endMinute = hoursFor(finish)[0] * 60 + finish.minute;
				if (endMinute === startMinute) return askDetails("endTime", draft, activeSignal, "What time should it finish?");
				end = timeOnDay(endMinute < startMinute ? day.clone().add(1, "day") : day, finish, calendar.zone);
				if (!end) return askDetails("endTime", draft, activeSignal, "That time is skipped by the clock change. What time should it end?");
			}
			const when = hasEndTime ? timeRangeLabel(start, end) : `${dateAndTime(start)}, for one hour`;
			return confirm(`Save ${title} on ${calendar.name}, ${when}?`,
				() => calendar.add(title, start, end), draft, (nextSignal) => askDetails("time", draft, nextSignal), activeSignal);
		}

		let matches = matchingEvents(await calendar.list(day, activeSignal), title, time, calendar.zone);
		if (activeSignal.aborted) return;
		if (moving) {
			matches = matches.filter((event) => (event.start?.dateTime || event.start?.date) && eventTime(event.start, calendar.zone).isSame(day, "day"));
		}
		if (!matches.length) {
			const retry = (nextSignal) => askDetails("day", draft, nextSignal);
			return ask(`I found no match on ${calendar.name}. Say another day or tell me what to change.`,
				(answer, nextSignal) => correctDraft(answer, draft, nextSignal) ?? retry(nextSignal), activeSignal, retry);
		}
		if (matches.length === 1) return pick(matches[0], draft, (nextSignal) => askDetails("day", draft, nextSignal), activeSignal);
		if (matches.length <= 4) return choose(matches, draft, activeSignal);
		return askDetails("time", draft, activeSignal, "I found several matches. What time is the event?");
	};
	return details((moving ? splitMoveRequest : splitEventRequest)(value, calendar.zone), signal);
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
	const day = resolveCalendarDay(requested, null, now.getTime())?.toDate();
	if (!day) return "Which day should I check?";
	const when = ["today", "tomorrow"].includes(requested) ? requested : dateFormat.format(day);
	const scheduled = eventsForDay(events, day);
	if (!scheduled.length) return `There are no events ${when}.`;
	const titles = scheduled.slice(0, 3).map((event) => eventLabelForDay(event, day));
	if (scheduled.length > 3) titles.push(`There are ${scheduled.length - 3} more`);
	return `${when[0].toUpperCase() + when.slice(1)}, ${titles.join(". ")}.`;
}

module.exports = { calendarAnswer, calendarDayRequest, calendarEditingConfigured, checkGoogleCalendar, editEvent, googleCalendarId, resolveCalendarDay };
