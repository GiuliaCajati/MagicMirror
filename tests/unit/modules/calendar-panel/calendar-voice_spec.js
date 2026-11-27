import { describe, expect, it, vi } from "vitest";
import CalendarVoice from "../../../../modules/calendar-panel/calendar-voice";

const { calendarAnswer, calendarDayRequest, editEvent, googleCalendarId } = CalendarVoice;

describe("writable Google calendar selection", () => {
	const familyFeed = "https://calendar.google.com/calendar/ical/family%40group.calendar.google.com/private-placeholder/basic.ics";
	const workFeed = "https://calendar.google.com/calendar/ical/work%40example.test/public/basic.ics";
	const setup = (...urls) => ({ modules: [{ module: "calendar", config: { calendars: urls.map((url) => ({ url })) } }] });

	it("uses the calendar ID from the one configured Google feed", () => {
		const config = setup(familyFeed, familyFeed, "https://example.test/events.ics");
		config.modules.push({ ...setup(workFeed).modules[0], disabled: true });
		expect(googleCalendarId(config, "")).toBe("family@group.calendar.google.com");
	});

	it("requires an explicit ID when multiple Google calendars are configured", () => {
		const config = setup(familyFeed, workFeed);
		expect(googleCalendarId(config, "")).toBeNull();
		expect(googleCalendarId(config, " work@example.test ")).toBe("work@example.test");
	});

	it("ignores other hosts and malformed Google feed paths", () => {
		const lookalike = familyFeed.replace("calendar.google.com/", "calendar.google.com.example.test/");
		const invalidEncoding = familyFeed.replace("family%40", "%invalid");
		expect(googleCalendarId(setup(lookalike, invalidEncoding), "")).toBeNull();
	});
});

/**
 * Capture the current prompt and use a writable calendar mock.
 * @param {string} action Calendar mutation.
 * @param {string} request Dictated event details.
 * @param {Array<object>} events Available Google event instances.
 * @returns {Promise<object>} Conversation controls and mocks.
 */
async function startEdit (action, request, events = []) {
	let turn;
	const calendar = {
		name: "Family",
		zone: "America/New_York",
		add: vi.fn().mockResolvedValue(undefined),
		remove: vi.fn().mockResolvedValue(undefined),
		list: vi.fn().mockResolvedValue(events)
	};
	const reply = vi.fn();
	const refresh = vi.fn();
	const signal = new AbortController().signal;
	await editEvent(action, request, {
		ask: (prompt, answer, _signal, retry) => { turn = { prompt, answer, retry }; },
		reply,
		refresh,
		commit: (operation) => operation()
	}, signal, calendar);
	return {
		prompt: () => turn.prompt,
		say: (text) => turn.answer(text, signal),
		retry: () => turn.retry(signal),
		calendar,
		reply,
		refresh
	};
}

describe("calendar voice conversation", () => {
	it("accepts date and time together, then reads back a correction before saving", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class");
		expect(turn.prompt()).toBe("What day?");
		await turn.say("Saturday around six in the evening");
		expect(turn.prompt()).toMatch(/Save spin class on Family, Saturday, .+ at 6:00 PM/);
		await turn.say("No, seven thirty in the evening instead");
		expect(turn.prompt()).toMatch(/Save spin class on Family, Saturday, .+ at 7:30 PM/);
		expect(turn.calendar.add).not.toHaveBeenCalled();

		await turn.say("that's right");
		expect(turn.calendar.add).toHaveBeenCalledOnce();
		expect(turn.calendar.add.mock.calls[0][1].format("dddd HH:mm")).toBe("Saturday 19:30");
		expect(turn.refresh).toHaveBeenCalledOnce();
	});

	it("keeps known details when the time is unclear and lets the user retry the proposed time", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class tomorrow at 13 p.m.");
		expect(turn.prompt()).toBe("What time?");
		await turn.say("noon");
		expect(turn.prompt()).toMatch(/Save spin class on Family, .+ at 12:00 PM/);
		await turn.retry();
		expect(turn.prompt()).toBe("What time?");
		await turn.say("6pm");
		expect(turn.prompt()).toMatch(/Save spin class on Family, .+ at 6:00 PM/);
		expect(turn.calendar.add).not.toHaveBeenCalled();
	});

	it("lets a user pick a recurring occurrence by time with a new confirmation", async () => {
		const morning = { id: "morning", etag: "first", recurringEventId: "series", summary: "Spin class", start: { dateTime: "2026-11-28T06:00:00-05:00" } };
		const evening = { id: "evening", etag: "second", recurringEventId: "series", summary: "Spin class", start: { dateTime: "2026-11-28T18:00:00-05:00" } };
		const turn = await startEdit("REMOVE_EVENT", "spin class on Saturday", [morning, evening]);
		expect(turn.prompt()).toMatch(/^Which one\?/);
		await turn.say("the evening one");
		expect(turn.prompt()).toMatch(/^Remove Spin class, Saturday, November 28, at 6:00 PM from Family\?$/);
		await turn.say("yes if it is repeated");
		expect(turn.calendar.remove).not.toHaveBeenCalled();
		await turn.retry();
		expect(turn.prompt()).toMatch(/^Which one\?/);
		await turn.say("the one at 6 pm");
		// Contextual time phrases are accepted after the choices have been read.
		expect(turn.prompt()).toMatch(/at 6:00 PM from Family\?$/);
		await turn.say("yes, remove that one");
		expect(turn.calendar.remove).toHaveBeenCalledExactlyOnceWith(evening);
		expect(turn.refresh).toHaveBeenCalledOnce();
	});

	it("reads a natural day query using the calendar’s local day", () => {
		const now = new Date(2026, 10, 27, 12);
		const start = new Date(2026, 10, 28, 8).getTime();
		const events = [{ start, end: start + 3_600_000, title: "Cycling" }];
		expect(calendarDayRequest("What about Saturday?")).toBe("saturday");
		expect(calendarDayRequest("Am I free today?")).toBe("today");
		expect(calendarDayRequest("open YouTube")).toBeNull();
		expect(calendarAnswer(events, "saturday", now)).toBe("Saturday, November 28, Cycling at 8:00 AM.");
		expect(calendarAnswer(events, true, now)).toBe("Tomorrow, Cycling at 8:00 AM.");
		expect(calendarAnswer(events, "today", now)).toBe("There are no events today.");
	});
});
