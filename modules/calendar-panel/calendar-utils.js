const CalendarPanelUtils = (() => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const daysPerView = new Map([["day", 1], ["week", 7], ["agenda", 14]]);

	/**
	 * Convert the calendar module's millisecond timestamp to a Date.
	 * @param {string|number} value Milliseconds since the Unix epoch.
	 * @returns {Date|null} A valid date, or null for invalid input.
	 */
	function toDate (value) {
		const timestamp = typeof value === "number" ? value : Number(value);
		if (!Number.isFinite(timestamp)) return null;
		const date = new Date(timestamp);
		return Number.isNaN(date.getTime()) ? null : date;
	}

	/**
	 * Sanitize, deduplicate, and sort the event list broadcast by the built-in calendar.
	 * @param {unknown} payload The CALENDAR_EVENTS payload.
	 * @returns {Array<object>} Normalized event objects.
	 */
	function normalizeEvents (payload) {
		if (!Array.isArray(payload)) return [];

		const seen = new Set();
		const events = [];
		for (const item of payload) {
			if (!item || typeof item !== "object") continue;
			const start = toDate(item.startDate);
			const end = toDate(item.endDate);
			if (!start || !end || end <= start) continue;

			const title = typeof item.title === "string" && item.title.trim() ? item.title : "Untitled event";
			const key = `${title}\u0000${start.getTime()}\u0000${end.getTime()}`;
			if (seen.has(key)) continue;
			seen.add(key);

			events.push({
				title,
				start: start.getTime(),
				end: end.getTime(),
				fullDay: item.fullDayEvent === true,
				recurring: item.recurringEvent === true,
				location: typeof item.location === "string" ? item.location : "",
				description: typeof item.description === "string" ? item.description : "",
				calendarName: typeof item.calendarName === "string" ? item.calendarName : ""
			});
		}

		return events.sort((a, b) => a.start - b.start || a.end - b.end || a.title.localeCompare(b.title));
	}

	/**
	 * Return local midnight for a date.
	 * @param {Date} date A local date.
	 * @returns {Date} Local midnight on that date.
	 */
	function startOfDay (date) {
		return new Date(date.getFullYear(), date.getMonth(), date.getDate());
	}

	/**
	 * Add local calendar days without assuming each day is 24 hours.
	 * @param {Date} date The starting date.
	 * @param {number} days The number of calendar days to add.
	 * @returns {Date} The resulting local date.
	 */
	function addDays (date, days) {
		const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
		result.setDate(result.getDate() + days);
		return result;
	}

	/**
	 * Return the Sunday that starts the date's local week.
	 * @param {Date} date A local date.
	 * @returns {Date} The local Sunday at the start of that week.
	 */
	function startOfWeek (date) {
		return addDays(startOfDay(date), -date.getDay());
	}

	/**
	 * Create a sequence of local calendar dates.
	 * @param {Date} start The first date.
	 * @param {number} count The number of dates to create.
	 * @returns {Date[]} Local dates in ascending order.
	 */
	function daysInRange (start, count) {
		return Array.from({ length: count }, (_, index) => addDays(start, index));
	}

	/**
	 * Find the first date displayed by the six-row month grid.
	 * @param {Date} date A date in the displayed month.
	 * @returns {Date} The Sunday starting the grid.
	 */
	function monthGridStart (date) {
		return startOfWeek(new Date(date.getFullYear(), date.getMonth(), 1));
	}

	/**
	 * Return the half-open date interval represented by a view.
	 * @param {string} view The active calendar view.
	 * @param {Date} anchor A date in the displayed period.
	 * @returns {{start: Date, end: Date}} The period start and exclusive end.
	 */
	function viewRange (view, anchor) {
		if (view === "month") {
			const start = monthGridStart(anchor);
			return { start, end: addDays(start, 42) };
		}
		const start = view === "week" ? startOfWeek(anchor) : startOfDay(anchor);
		return { start, end: addDays(start, daysPerView.get(view) ?? daysPerView.get("agenda")) };
	}

	/**
	 * Step between periods using local dates.
	 * @param {string} view The active calendar view.
	 * @param {Date} anchor A date in the displayed period.
	 * @param {number} direction Number of periods forward or backward.
	 * @returns {Date} A date in the requested period.
	 */
	function shiftViewDate (view, anchor, direction) {
		return view === "month"
			? new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1)
			: addDays(anchor, direction * (daysPerView.get(view) ?? daysPerView.get("agenda")));
	}

	/**
	 * Check whether a view interval fits within the fetched event window.
	 * @param {{start: Date, end: Date}} range The displayed interval.
	 * @param {{start: Date, end: Date}|undefined} loadedRange The fetch interval.
	 * @returns {boolean} True when the whole interval is available.
	 */
	function isInLoadedRange (range, loadedRange) {
		return !!loadedRange && range.start >= loadedRange.start && range.end <= loadedRange.end;
	}

	/**
	 * Select events that overlap one local calendar day.
	 * @param {Array<object>} events Normalized events.
	 * @param {Date} day The local calendar day.
	 * @returns {Array<object>} Events overlapping that day.
	 */
	function eventsForDay (events, day) {
		const start = startOfDay(day).getTime();
		const end = addDays(day, 1).getTime();	// Local calendar arithmetic handles DST days.
		return events.filter((event) => event.start < end && event.end > start);
	}

	/**
	 * Return a stable local date key.
	 * @param {Date} date A local date.
	 * @returns {string} A YYYY-MM-DD date key.
	 */
	function dayKey (date) {
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
	}

	/**
	 * Convert an event's exclusive end to its final included instant.
	 * @param {object} event A normalized event.
	 * @returns {{start: Date, end: Date}} Inclusive displayed dates.
	 */
	function eventDateRange (event) {
		const start = new Date(event.start);
		const inclusiveEnd = new Date(event.end - 1);	// ICS DTEND is exclusive for all-day events.
		return { start, end: inclusiveEnd };
	}

	/**
	 * Format the event time as it appears within a day cell.
	 * @param {object} event A normalized event.
	 * @param {Date} day The displayed local day.
	 * @param {string|undefined} locale An optional Intl locale.
	 * @returns {string} A time or all-day label.
	 */
	function eventTimeForDay (event, day, locale = undefined) {
		if (event.fullDay) return "All day";
		const start = new Date(event.start);
		const end = new Date(event.end);
		const dayStart = startOfDay(day);
		if (start < dayStart) return "Continues";
		const timeFormat = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
		const startText = timeFormat.format(start);
		if (start.getFullYear() !== day.getFullYear() || start.getMonth() !== day.getMonth() || start.getDate() !== day.getDate()) {
			return "Continues";
		}
		const endIsSameDay = end.getFullYear() === day.getFullYear() && end.getMonth() === day.getMonth() && end.getDate() === day.getDate();
		return endIsSameDay ? `${startText} – ${timeFormat.format(end)}` : `${startText} – continues`;
	}

	/**
	 * Format an event date and time for the detail view.
	 * @param {object} event A normalized event.
	 * @param {string|undefined} locale An optional Intl locale.
	 * @returns {string} A local date and time description.
	 */
	function eventDetailDate (event, locale = undefined) {
		const { start, end } = eventDateRange(event);
		if (event.fullDay) {
			const format = new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", year: "numeric" });
			const first = format.format(start);
			return dayKey(start) === dayKey(end) ? `${first} · All day` : `${first} – ${format.format(end)} · All day`;
		}
		const dateFormat = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
		const timeFormat = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
		const sameDay = dayKey(start) === dayKey(end);
		return sameDay
			? `${dateFormat.format(start)} · ${timeFormat.format(start)} – ${timeFormat.format(new Date(event.end))}`
			: `${dateFormat.format(start)} ${timeFormat.format(start)} – ${dateFormat.format(end)} ${timeFormat.format(new Date(event.end))}`;
	}

	/**
	 * Describe the configured past and future fetch window around today.
	 * @param {Date} now The current local time.
	 * @param {number} maximumNumberOfDays Days loaded before and after today.
	 * @returns {{start: Date, end: Date}} The local fetch interval.
	 */
	function loadedWindow (now, maximumNumberOfDays) {
		const today = startOfDay(now);
		return {
			start: addDays(today, -maximumNumberOfDays),
			end: addDays(today, maximumNumberOfDays)
		};
	}

	return {
		DAY_MS,
		addDays,
		dayKey,
		daysInRange,
		eventDateRange,
		eventDetailDate,
		eventTimeForDay,
		eventsForDay,
		isInLoadedRange,
		loadedWindow,
		monthGridStart,
		shiftViewDate,
		normalizeEvents,
		startOfDay,
		startOfWeek,
		viewRange
	};
})();

if (typeof module !== "undefined" && module.exports) {
	module.exports = CalendarPanelUtils;
} else {
	window.CalendarPanelUtils = CalendarPanelUtils;
}
