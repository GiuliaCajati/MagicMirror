const { sign } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const moment = require("moment-timezone");
const { addDays, eventTimeForDay, eventsForDay } = require("./calendar-utils.js");
const { choiceNumber, normalizeSpeech, spokenNumber } = require("../voice-commands/command-matcher.js");

const weekdays = "sunday monday tuesday wednesday thursday friday saturday".split(" ");
const dayPattern = new RegExp(`\\b(?:on )?(today|tomorrow|(?:(?:this|next) )?(?:${weekdays.join("|")}))$`, "i");
const keyPath = join(homedir(), ".config", "magicmirror", "calendar-service-account.json");
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendars.readonly";

function calendarEditingConfigured () {
	return Boolean(process.env.MM_GOOGLE_CALENDAR_ID && existsSync(keyPath));
}

async function googleRequest (url, options, signal) {
	const timeout = AbortSignal.timeout(8000);
	const response = await fetch(url, {
		...options,
		redirect: "error",
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout
	});
	if (!response.ok) throw new Error(`Google Calendar returned HTTP ${response.status}`);
	return response.status === 204 ? null : response.json();
}

async function openGoogleCalendar (signal) {
	const calendarId = process.env.MM_GOOGLE_CALENDAR_ID;
	if (!calendarId || !existsSync(keyPath)) return null;
	let key;
	try {
		key = JSON.parse(readFileSync(keyPath, "utf8"));
	} catch {
		throw new Error("Could not read the calendar service account key");
	}
	const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const issued = Math.floor(Date.now() / 1000);
	const claim = [
		encode({ alg: "RS256", typ: "JWT", kid: key.private_key_id }),
		encode({ iss: key.client_email, scope, aud: tokenUrl, iat: issued, exp: issued + 600 })
	].join(".");
	const assertion = `${claim}.${sign("RSA-SHA256", Buffer.from(claim), key.private_key).toString("base64url")}`;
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

function parseDay (value, zone, now = Date.now()) {
	const day = moment.tz(now, zone).startOf("day");
	const phrase = normalizeSpeech(value).replace(/^on /, "");
	if (phrase === "today") return day;
	if (phrase === "tomorrow") return day.add(1, "day");
	const weekday = weekdays.indexOf(phrase.replace(/^(?:this|next) /, ""));
	if (weekday < 0) return null;
	const offset = (weekday - day.day() + 7) % 7;
	return day.add(offset || (phrase.startsWith("next ") ? 7 : 0), "day");
}

function parseTime (value) {
	const raw = value.trim().match(/^(.*?)(?:\s*([ap])\s*\.?\s*m\.?)?$/i);
	const meridiem = raw[2]?.toLowerCase();
	const text = normalizeSpeech(raw[1]);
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
	let title = request.trim();
	let time;
	const at = title.match(/\bat ((?!.*\bat ).+)$/i);
	if (at) {
		const suffix = at[1].match(dayPattern);
		time = parseTime(suffix ? at[1].slice(0, suffix.index).trim() : at[1]);
		if (time) title = title.slice(0, at.index).trim() + (suffix ? ` ${suffix[0]}` : "");
	}
	const match = title.match(dayPattern);
	return {
		title: (match ? title.slice(0, match.index) : title).trim(),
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

	const confirm = (label, operation, currentSignal) => ask(label, async (answer, activeSignal) => {
		const phrase = normalizeSpeech(answer);
		if (["no", "no thanks"].includes(phrase)) return reply("Cancelled.", activeSignal);
		if (!["yes", "confirm", "yes please", "go ahead"].includes(phrase)) return confirm(label, operation, activeSignal);
		if (activeSignal.aborted) return;
		try {
			await commit(operation);
		} catch {
			return reply("I couldn’t confirm the change. Check Google Calendar.", activeSignal);
		}
		refresh();
		return reply(adding ? "Event saved." : "Event removed.", activeSignal);
	}, currentSignal);

	const remove = (event, activeSignal) => confirm(
		`Remove ${eventLabel(event, calendar.zone)} from ${calendar.name}?`,
		() => calendar.remove(event),
		activeSignal
	);
	const choose = (events, activeSignal) => {
		const labels = events.map((event, index) => `${index + 1}, ${eventLabel(event, calendar.zone)}${event.location ? `, ${event.location}` : ""}`);
		return ask(`Which one? ${labels.join(". ")}.`, (answer, nextSignal) => {
			const event = events[choiceNumber(answer) - 1];
			return event ? remove(event, nextSignal) : choose(events, nextSignal);
		}, activeSignal);
	};

	const details = async ({ title, day, time }, activeSignal) => {
		if (!title) return ask("What is the event called?", (answer, nextSignal) => details({ title: answer, day, time }, nextSignal), activeSignal);
		if (!day) return ask("What day?", (answer, nextSignal) => details({ title, day: parseDay(answer, calendar.zone), time }, nextSignal), activeSignal);
		if (adding) {
			if (!time) return ask("What time?", (answer, nextSignal) => details({ title, day, time: parseTime(answer) }, nextSignal), activeSignal);
			if (!time.meridiem) return ask("A.M. or P.M.?", (answer, nextSignal) => {
				const meridiem = normalizeSpeech(answer).replaceAll(" ", "");
				const clarified = ["am", "pm"].includes(meridiem) ? { ...time, meridiem: meridiem[0] } : parseTime(answer) ?? time;
				return details({ title, day, time: clarified }, nextSignal);
			}, activeSignal);
			const hour = hoursFor(time)[0];
			const start = day.clone().hours(hour).minutes(time.minute);
			if (start.hours() !== hour) return ask("That time is skipped by the clock change. What time?", (answer, nextSignal) => details({ title, day, time: parseTime(answer) }, nextSignal), activeSignal);
			return confirm(`Save ${title} on ${calendar.name}, ${start.format("dddd, MMMM D, [at] h:mm A")}, for one hour?`,
				() => calendar.add(title, start), activeSignal);
		}

		const matches = matchingEvents(await calendar.list(day, activeSignal), title, time, calendar.zone);
		if (activeSignal.aborted) return;
		if (!matches.length) return reply(`I found no matching event on ${calendar.name}.`, activeSignal);
		if (matches.length === 1) return remove(matches[0], activeSignal);
		if (matches.length <= 4) return choose(matches, activeSignal);
		return ask("I found several matches. What time is the event?", (answer, nextSignal) => {
			const chosenTime = parseTime(answer);
			return details({ title, day, time: chosenTime }, nextSignal);
		}, activeSignal);
	};
	return details(splitEventRequest(value, calendar.zone), signal);
}

function calendarAnswer (events, tomorrow, now = new Date()) {
	if (!events) return "The calendar is still loading.";
	const timeLabel = (event, day) => eventTimeForDay(event, day, "en-US");
	if (!tomorrow) {
		const next = events.find(({ start }) => start >= now.getTime());
		if (!next) return "No upcoming events are on the calendar.";
		const day = new Date(next.start);
		const date = day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
		return `Next is ${next.title}, ${date}, ${timeLabel(next, day)}.`;
	}
	const day = addDays(now, 1);
	const scheduled = eventsForDay(events, day);
	if (!scheduled.length) return "There are no events tomorrow.";
	const titles = scheduled.slice(0, 3).map((event) => `${event.title}, ${timeLabel(event, day)}`);
	if (scheduled.length > 3) titles.push(`and ${scheduled.length - 3} more`);
	return `Tomorrow, ${titles.join(". ")}.`;
}

module.exports = { calendarAnswer, calendarEditingConfigured, editEvent };
