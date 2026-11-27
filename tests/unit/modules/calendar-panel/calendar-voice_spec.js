import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CalendarVoice from "../../../../modules/calendar-panel/calendar-voice";

const { calendarAnswer, calendarDayRequest, editEvent, googleCalendarId, resolveCalendarDay } = CalendarVoice;

describe("spoken calendar dates", () => {
	const now = new Date("2026-11-28T01:00:00Z");

	it.each(["December 3rd", "December third", "the third of December", "12/3", "twelve slash three"])("resolves %s with the mirror’s time zone", (date) => {
		expect(resolveCalendarDay(date, undefined, now)?.format()).toBe("2026-12-03T00:00:00-05:00");
	});

	it.each(["December twenty-third, 2027", "the twenty-third of December twenty twenty seven", "2027-12-23", "12/23/2027"])("uses the explicit year in %s", (date) => {
		expect(resolveCalendarDay(date, undefined, now)?.format("YYYY-MM-DD")).toBe("2027-12-23");
	});

	it("uses the next occurrence when the year is omitted", () => {
		expect(resolveCalendarDay("January first", undefined, now)?.format("YYYY-MM-DD")).toBe("2027-01-01");
		expect(resolveCalendarDay("February 29", undefined, now)?.format("YYYY-MM-DD")).toBe("2028-02-29");
		expect(resolveCalendarDay("today", undefined, now)?.format("YYYY-MM-DD")).toBe("2026-11-27");
	});

	it.each(["the third", "December", "April 31", "February 29 2027", "13/3", "0/10"])("rejects an incomplete or invalid date %s", (date) => {
		expect(resolveCalendarDay(date, undefined, now)).toBeNull();
	});
});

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
		move: vi.fn().mockResolvedValue(undefined),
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
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		// It's Friday evening in New York and already Saturday in UTC.
		vi.setSystemTime(new Date("2026-11-28T01:00:00Z"));
	});

	afterEach(() => vi.useRealTimers());

	it.each(["spin class tomorrow from 6 to 7 PM", "spin class tomorrow from six to seven p m"])("saves the explicit range in New York for %s", async (request) => {
		const turn = await startEdit("ADD_EVENT", request);
		expect(turn.prompt()).toBe("Save spin class on Family, Saturday, November 28, at 6:00 PM to 7:00 PM?");
		expect(turn.calendar.add).not.toHaveBeenCalled();

		await turn.say("yes");
		const [title, start, end] = turn.calendar.add.mock.calls[0];
		expect(title).toBe("spin class");
		expect(start.format()).toBe("2026-11-28T18:00:00-05:00");
		expect(end.format()).toBe("2026-11-28T19:00:00-05:00");
		expect(turn.reply).toHaveBeenCalledWith("Event saved.", expect.anything(), true);
	});

	it("asks for an unclear end time instead of using the default duration", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class tomorrow from six PM to later");
		expect(turn.prompt()).toBe("What time should it end?");
		await turn.say("seven thirty");
		expect(turn.prompt()).toContain("6:00 PM to 7:30 PM?");
		await turn.say("no");
		expect(turn.calendar.add).not.toHaveBeenCalled();
		expect(turn.reply).toHaveBeenCalledWith("Cancelled.", expect.anything());
	});

	const recurringInstance = {
		id: "spin-instance",
		recurringEventId: "spin-series",
		etag: "instance-version",
		summary: "Spin class",
		start: { dateTime: "2026-11-28T18:00:00-05:00" },
		end: { dateTime: "2026-11-28T19:30:00-05:00" }
	};

	it("offers two matches, moves only the chosen occurrence and confirms after Google succeeds", async () => {
		const earlier = { ...recurringInstance, id: "earlier", start: { dateTime: "2026-11-28T06:00:00-05:00" }, end: { dateTime: "2026-11-28T07:00:00-05:00" } };
		const turn = await startEdit("MOVE_EVENT", "tomorrow’s spin class to 8 PM", [earlier, recurringInstance]);
		expect(turn.prompt()).toMatch(/^Which one\? 1, Spin class.+ 2, Spin class/);
		await turn.say("second one");
		expect(turn.prompt()).toBe("Move Spin class, Saturday, November 28, at 6:00 PM on Family to Saturday, November 28, at 8:00 PM to 9:30 PM?");
		expect(turn.calendar.move).not.toHaveBeenCalled();
		const saved = Promise.withResolvers();
		turn.calendar.move.mockReturnValueOnce(saved.promise);
		const saving = turn.say("yes");
		const [event, start, end] = turn.calendar.move.mock.calls[0];
		expect(event.id).toBe("spin-instance");
		expect(start.format()).toBe("2026-11-28T20:00:00-05:00");
		expect(end.diff(start, "minutes")).toBe(90);
		expect(turn.reply).not.toHaveBeenCalled();
		expect(turn.refresh).not.toHaveBeenCalled();
		saved.resolve();
		await saving;
		expect(turn.reply).toHaveBeenCalledWith("Event moved.", expect.anything(), true);
		expect(turn.refresh).toHaveBeenCalledOnce();
	});

	it("never confirms a move that conflicts with a change in Google Calendar", async () => {
		const turn = await startEdit("MOVE_EVENT", "tomorrow s spin class to eight p m", [recurringInstance]);
		expect(turn.prompt()).toContain("8:00 PM to 9:30 PM?");
		turn.calendar.move.mockRejectedValueOnce(Object.assign(new Error("Version conflict"), { status: 412 }));
		await turn.say("move it");
		expect(turn.reply).toHaveBeenCalledWith("That event changed in Google Calendar. Please ask again.", expect.anything());
		expect(turn.refresh).not.toHaveBeenCalled();
	});

	it("accepts date and time together, then reads back a correction before saving", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class");
		expect(turn.prompt()).toBe("What date? Say tomorrow, a weekday, or a month and day like December third.");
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

	it("accepts a date and time in either order and announces a different year", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class at seven PM on the third of December twenty twenty seven");
		expect(turn.prompt()).toBe("Save spin class on Family, Friday, December 3, 2027, at 7:00 PM, for one hour?");
		await turn.say("yes");
		expect(turn.calendar.add.mock.calls[0][1].format("YYYY-MM-DD HH:mm")).toBe("2027-12-03 19:00");
	});

	it("clarifies a missing month without asking again for the time or day number", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class at 6 PM");
		await turn.say("the third");
		expect(turn.prompt()).toMatch(/^Which month\?/);
		await turn.say("December");
		expect(turn.prompt()).toMatch(/Thursday, December 3, at 6:00 PM/);
		expect(turn.calendar.add).not.toHaveBeenCalled();
	});

	it("explains an impossible date and accepts a calendar date on retry", async () => {
		const turn = await startEdit("ADD_EVENT", "spin class on February 30 at 6 PM");
		expect(turn.prompt()).toMatch(/^That date doesn’t exist\./);
		await turn.say("12/3");
		expect(turn.prompt()).toMatch(/^Save spin class on Family, Thursday, December 3, at 6:00 PM/);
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
		expect(calendarDayRequest("What is on December third?")).toBe("december third");
		expect(calendarDayRequest("Calendar for 12/3")).toBe("12 slash 3");
		expect(calendarDayRequest("open YouTube")).toBeNull();
		expect(calendarAnswer(events, "saturday", now)).toBe("Saturday, November 28, Cycling at 8:00 AM.");
		expect(calendarAnswer(events, true, now)).toBe("Tomorrow, Cycling at 8:00 AM.");
		expect(calendarAnswer(events, "today", now)).toBe("There are no events today.");
	});
});
