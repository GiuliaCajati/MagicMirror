import { afterAll, beforeAll, describe, expect, it } from "vitest";
import CalendarPanelUtils from "../../../../modules/calendar-panel/calendar-utils";

const originalTimezone = process.env.TZ;

beforeAll(() => {
	process.env.TZ = "America/New_York";
});

afterAll(() => {
	if (originalTimezone === undefined) delete process.env.TZ;
	else process.env.TZ = originalTimezone;
});

/**
	* Create a date in the test timezone.
 * @param {number} year Calendar year.
 * @param {number} month One-based calendar month.
 * @param {number} day Calendar day.
 * @param {number} hour Local hour.
 * @param {number} minute Local minute.
 * @returns {Date} The requested local date.
 */
function localDate (year, month, day, hour = 0, minute = 0) {
	return new Date(year, month - 1, day, hour, minute);
}

/**
	* Build a calendar notification event without using the configured feed.
 * @param {string} title Event title.
 * @param {Date} start Event start.
 * @param {Date} end Event exclusive end.
 * @param {object} extra Additional event properties.
 * @returns {object} A CALENDAR_EVENTS sample.
 */
function sampleEvent (title, start, end, extra = {}) {
	return {
		title,
		startDate: String(start.getTime()),
		endDate: String(end.getTime()),
		fullDayEvent: false,
		recurringEvent: false,
		...extra
	};
}

describe("calendar panel event processing", () => {
	it("normalizes millisecond timestamp strings and removes duplicate broadcasts", () => {
		const event = sampleEvent("Planning", localDate(2026, 10, 31, 10), localDate(2026, 10, 31, 11));
		const events = CalendarPanelUtils.normalizeEvents([event, { ...event }, null]);

		expect(events).toHaveLength(1);
		expect(events[0].start).toBe(localDate(2026, 10, 31, 10).getTime());
	});

	it("keeps separate recurring instances and overlapping appointments", () => {
		const first = sampleEvent("Standup", localDate(2026, 10, 31, 9), localDate(2026, 10, 31, 10), { recurringEvent: true });
		const overlap = sampleEvent("Review", localDate(2026, 10, 31, 9, 30), localDate(2026, 10, 31, 10, 30));
		const laterInstance = sampleEvent("Standup", localDate(2026, 11, 1, 9), localDate(2026, 11, 1, 10), { recurringEvent: true });
		const events = CalendarPanelUtils.normalizeEvents([first, overlap, laterInstance]);

		expect(CalendarPanelUtils.eventsForDay(events, localDate(2026, 10, 31))).toHaveLength(2);
		expect(events).toHaveLength(3);
	});

	it("treats an all-day event end as exclusive across local dates", () => {
		const start = localDate(2026, 5, 10);
		const exclusiveEnd = localDate(2026, 5, 12);
		const [event] = CalendarPanelUtils.normalizeEvents([sampleEvent("Long weekend", start, exclusiveEnd, { fullDayEvent: true })]);

		expect(CalendarPanelUtils.eventsForDay([event], localDate(2026, 5, 10))).toHaveLength(1);
		expect(CalendarPanelUtils.eventsForDay([event], localDate(2026, 5, 11))).toHaveLength(1);
		expect(CalendarPanelUtils.eventsForDay([event], localDate(2026, 5, 12))).toHaveLength(0);
		expect(CalendarPanelUtils.eventDetailDate(event, "en-US")).toContain("May 10, 2026 – May 11, 2026");
	});

	it("uses local calendar arithmetic across the daylight saving transition", () => {
		const start = localDate(2026, 3, 8);
		const day = CalendarPanelUtils.viewRange("day", start);
		const nextDay = CalendarPanelUtils.shiftViewDate("day", start, 1);

		expect(day).toEqual({ start, end: nextDay });
		expect(nextDay.getDate()).toBe(9);
		expect(nextDay.getTime() - start.getTime()).toBe(23 * 60 * 60 * 1000);
	});

	it("identifies periods outside the configured loaded window", () => {
		const now = localDate(2026, 10, 31);
		const loaded = CalendarPanelUtils.loadedWindow(now, 365);
		const inside = CalendarPanelUtils.viewRange("week", now);
		const outside = CalendarPanelUtils.viewRange("week", localDate(2024, 10, 1));

		expect(CalendarPanelUtils.isInLoadedRange(inside, loaded)).toBe(true);
		expect(CalendarPanelUtils.isInLoadedRange(outside, loaded)).toBe(false);
	});
});
