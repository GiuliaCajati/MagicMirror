import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import CalendarPanelUtils from "../../../../modules/calendar-panel/calendar-utils";

const calendarSource = readFileSync(new URL("../../../../modules/calendar-panel/calendar-panel.js", import.meta.url), "utf8");
const workoutSource = readFileSync(new URL("../../../../modules/workout/workout.js", import.meta.url), "utf8");
const voiceSource = readFileSync(new URL("../../../../modules/voice-commands/voice-commands.js", import.meta.url), "utf8");
let dom;

afterEach(() => {
	dom?.window.close();
	dom = null;
});

/**
	* Evaluate a MagicMirror module definition with isolated browser globals.
 * @param {string} source Module source code.
 * @param {object} globals Browser globals for the module.
 * @returns {object} The registered module definition.
 */
function registerModule (source, globals) {
	let definition;
	const Module = {
		register (_name, value) {
			definition = value;
		}
	};
	new Function("Module", "CalendarPanelUtils", "config", "document", "window", "Log", source)(
		Module,
		CalendarPanelUtils,
		globals.config || { locale: "en-US" },
		globals.document,
		globals.window,
		{ error: vi.fn() }
	);
	return definition;
}

/**
 * Create the custom modules in a lightweight DOM with panel notifications wired together.
 * @param {object} [options] Optional APIs supplied by the desktop renderer.
 * @param {object} [options.browser] Public YouTube bridge.
 * @param {typeof ResizeObserver} [options.ResizeObserver] Observer used to track player layout.
 * @returns {object} The modules and test DOM.
 */
function setupModules ({ browser, ResizeObserver } = {}) {
	dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
	dom.window.mmWorkoutYouTube = browser;
	dom.window.ResizeObserver = ResizeObserver;
	const calendar = registerModule(calendarSource, { document: dom.window.document, window: dom.window });
	const workout = registerModule(workoutSource, { document: dom.window.document, window: dom.window });
	calendar.sendNotification = (notification) => {
		if (notification === "CALENDAR_PANEL_OPEN") workout.notificationReceived(notification);
	};
	workout.config = { url: "https://www.youtube.com/watch?v=sample" };
	workout.sendNotification = (notification) => {
		if (notification === "WORKOUT_PANEL_OPEN") calendar.notificationReceived(notification);
	};
	calendar.start();
	workout.start();
	return { calendar, workout, window: dom.window, document: dom.window.document };
}

/**
 * Return sample data shaped like the built-in calendar event notification.
 * @param {string} title Event title.
 * @param {Date} date A local date on which the event occurs.
 * @returns {Array<object>} One sample event.
 */
function eventPayload (title = "Planning", date = new Date()) {
	const start = new Date(date);
	start.setHours(10, 0, 0, 0);
	const end = new Date(start.getTime() + 60 * 60 * 1000);
	return [
		{
			title,
			startDate: String(start.getTime()),
			endDate: String(end.getTime()),
			fullDayEvent: false,
			recurringEvent: false,
			location: "Studio",
			description: "Bring notes"
		}
	];
}

describe("calendar panel interactions", () => {
	it("opens one panel, switches views, navigates, shows event details, and closes with Escape", () => {
		const { calendar, window, document } = setupModules();
		calendar.notificationReceived("CALENDAR_EVENTS", eventPayload());
		const launcher = calendar.getDom();
		document.body.appendChild(launcher);
		launcher.querySelector(".calendar-open-button").click();
		const panel = document.querySelector("#calendar-panel");
		const escapeHandler = calendar.escapeHandler;
		calendar.openPanel();

		expect(document.querySelectorAll("#calendar-panel")).toHaveLength(1);
		expect(calendar.escapeHandler).toBe(escapeHandler);
		expect(panel.querySelector(".calendar-panel__month")).not.toBeNull();

		panel.querySelector("[data-view=\"week\"]").click();
		expect(panel.querySelector(".calendar-panel__week-grid")).not.toBeNull();
		panel.querySelector("[data-view=\"day\"]").click();
		expect(panel.querySelector(".calendar-panel__day")).not.toBeNull();
		panel.querySelector("[data-view=\"agenda\"]").click();
		expect(panel.querySelector(".calendar-panel__agenda")).not.toBeNull();
		const oldLabel = panel.querySelector(".calendar-panel__period").textContent;
		panel.querySelector(".calendar-panel__navigation button[aria-label=\"Next period\"]").click();
		expect(panel.querySelector(".calendar-panel__period").textContent).not.toBe(oldLabel);
		panel.querySelector(".calendar-panel__navigation button[aria-label=\"Go to today\"]").click();

		panel.querySelector(".calendar-panel__event").click();
		expect(panel.querySelector(".calendar-panel__detail h2").textContent).toBe("Planning");
		expect(panel.querySelector(".calendar-panel__detail").textContent).toContain("Studio");
		expect(panel.querySelector(".calendar-panel__detail").textContent).toContain("Bring notes");

		window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
		expect(document.querySelector("#calendar-panel")).toBeNull();
		expect(calendar.escapeHandler).toBeNull();
	});

	it("renders event text as text and shows the empty and narrow-layout states", () => {
		const { calendar, window } = setupModules();
		calendar.notificationReceived("CALENDAR_EVENTS", eventPayload("<img src=x onerror=alert(1)>"));
		calendar.openPanel();
		calendar.view = "agenda";
		calendar.renderContent();
		calendar.panel.querySelector(".calendar-panel__event").click();
		expect(calendar.panel.querySelector("img")).toBeNull();
		expect(calendar.panel.querySelector(".calendar-panel__detail h2").textContent).toContain("<img");

		calendar.selectedEvent = null;
		calendar.notificationReceived("CALENDAR_EVENTS", []);
		expect(calendar.panel.querySelector(".calendar-panel__status").textContent).toContain("No events");
		Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
		window.dispatchEvent(new window.Event("resize"));
		expect(calendar.getEffectiveView()).toBe("agenda");
	});

	it("opens the requested local day through voice, with day-size navigation and an empty state", () => {
		const { calendar, document, window } = setupModules();
		const voice = registerModule(voiceSource, { document, window });
		voice.sendNotification = (notification, payload) => calendar.notificationReceived(notification, payload);
		const day = CalendarPanelUtils.addDays(new Date(), 1);
		calendar.notificationReceived("CALENDAR_EVENTS", [
			...eventPayload("Requested day", day),
			...eventPayload("Another day", CalendarPanelUtils.addDays(day, -1))
		]);
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "day", date: "2026-02-30" } });
		expect(document.querySelector("#calendar-panel")).toBeNull();

		voice.socketNotificationReceived("VOICE_COMMAND", { action: "CALENDAR_VIEW", value: { view: "day", date: CalendarPanelUtils.dayKey(day) } });
		const panel = document.querySelector("#calendar-panel");
		expect(panel.querySelector("[data-view=\"day\"]").getAttribute("aria-pressed")).toBe("true");
		expect(panel.querySelector(".calendar-panel__period").textContent).toContain(String(day.getFullYear()));
		expect([...panel.querySelectorAll(".calendar-panel__event-title")].map((event) => event.textContent)).toEqual(["Requested day"]);

		panel.querySelector("[aria-label=\"Next period\"]").click();
		expect(CalendarPanelUtils.dayKey(calendar.anchorDate)).toBe(CalendarPanelUtils.dayKey(CalendarPanelUtils.addDays(day, 1)));
		expect(panel.querySelector(".calendar-panel__status").textContent).toBe("No events on this day.");
	});

	it("switches the open panel to the selected seven-day week on a narrow display", () => {
		const { calendar, document, window } = setupModules();
		Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
		const weekStart = CalendarPanelUtils.startOfWeek(new Date());
		const weekEnd = CalendarPanelUtils.addDays(weekStart, 6);
		calendar.notificationReceived("CALENDAR_EVENTS", [
			...eventPayload("Start of week", weekStart),
			...eventPayload("End of week", weekEnd),
			...eventPayload("Following week", CalendarPanelUtils.addDays(weekStart, 7))
		]);
		calendar.notificationReceived("CALENDAR_VIEW", { view: "day", date: CalendarPanelUtils.dayKey(weekEnd) });
		const panel = document.querySelector("#calendar-panel");
		panel.querySelector(".calendar-panel__event").click();
		expect(panel.querySelector(".calendar-panel__detail")).not.toBeNull();

		calendar.notificationReceived("CALENDAR_VIEW", { view: "week", date: CalendarPanelUtils.dayKey(weekEnd) });
		expect(document.querySelector("#calendar-panel")).toBe(panel);
		expect(panel.querySelector("[data-view=\"week\"]").getAttribute("aria-pressed")).toBe("true");
		expect(panel.querySelector(".calendar-panel__detail")).toBeNull();
		expect(panel.querySelectorAll(".calendar-panel__week-day")).toHaveLength(7);
		expect([...panel.querySelectorAll(".calendar-panel__event-title")].map((event) => event.textContent)).toEqual(["Start of week", "End of week"]);

		panel.querySelector("[aria-label=\"Next period\"]").click();
		expect([...panel.querySelectorAll(".calendar-panel__event-title")].map((event) => event.textContent)).toEqual(["Following week"]);
		panel.querySelector("[aria-label=\"Next period\"]").click();
		expect(panel.querySelector(".calendar-panel__status").textContent).toBe("No events this week.");
	});

	it("switches panels in both directions and unloads workout playback", () => {
		const { calendar, workout, document } = setupModules();
		calendar.notificationReceived("CALENDAR_EVENTS", eventPayload());
		calendar.openPanel();
		workout.openOverlay();
		const iframe = workout.overlay.querySelector("iframe");
		expect(document.querySelector("#calendar-panel")).toBeNull();
		expect(iframe.src).toContain("/embed/sample");
		expect(document.querySelectorAll(".workout-overlay")).toHaveLength(1);

		calendar.openPanel();
		expect(workout.overlay).toBeNull();
		expect(iframe.src).toBe("about:blank");
		expect(document.querySelectorAll("#calendar-panel")).toHaveLength(1);
		expect(document.querySelectorAll(".workout-overlay")).toHaveLength(0);
	});

	it("opens and closes both panels from voice notifications", () => {
		const { calendar, workout, document, window } = setupModules();
		const voice = registerModule(voiceSource, { document, window });
		voice.sendNotification = (notification, payload) => {
			calendar.notificationReceived(notification, payload);
			workout.notificationReceived(notification, payload);
		};
		workout.updateDom = vi.fn();
		expect(workout.getDom().querySelector(".workout-hint")).toBeNull();
		voice.socketNotificationReceived("VOICE_LISTENING", true);
		expect(workout.getDom().querySelector(".workout-hint")).not.toBeNull();

		voice.socketNotificationReceived("VOICE_COMMAND", "OPEN_CALENDAR");
		expect(document.querySelector("#calendar-panel")).not.toBeNull();
		voice.socketNotificationReceived("VOICE_COMMAND", "CLOSE_CALENDAR");
		expect(document.querySelector("#calendar-panel")).toBeNull();

		voice.socketNotificationReceived("VOICE_COMMAND", "START_WORKOUT");
		expect(document.querySelector(".workout-overlay")).not.toBeNull();
		voice.socketNotificationReceived("VOICE_COMMAND", "STOP_WORKOUT");
		expect(document.querySelector(".workout-overlay")).toBeNull();
	});

	it("uses the standalone YouTube launcher when the desktop bridge is unavailable", () => {
		const { workout } = setupModules();
		workout.sendSocketNotification = vi.fn();
		workout.getDom().querySelector(".workout-button").click();
		const iframe = workout.overlay.querySelector("iframe");
		const button = [...workout.overlay.querySelectorAll("button")].find((control) => control.textContent === "Open YouTube");
		button.click();
		expect(workout.sendSocketNotification).toHaveBeenCalledWith("OPEN_PUBLIC_YOUTUBE");
		workout.notificationReceived("OPEN_YOUTUBE_PANEL", { action: "home" });
		expect(workout.overlay.querySelector("iframe")).toBe(iframe);
	});

	it("opens public YouTube in the workout panel and updates the same bounds when resized", () => {
		const browser = { open: vi.fn(), resize: vi.fn(), close: vi.fn() };
		const observer = { observe: vi.fn(), disconnect: vi.fn() };
		const ResizeObserver = vi.fn(function () { return observer; });
		const { calendar, workout, window, document } = setupModules({ browser, ResizeObserver });
		const bounds = { x: 12, y: 456, width: 776, height: 332 };
		const measure = vi.spyOn(window.Element.prototype, "getBoundingClientRect").mockReturnValue(bounds);
		workout.openOverlay();
		const iframe = workout.overlay.querySelector("iframe");
		const button = [...workout.overlay.querySelectorAll("button")].find((control) => control.textContent === "Open YouTube");
		button.click();

		const overlay = workout.overlay;
		const content = overlay.querySelector(".workout-overlay-player");
		expect(overlay.getAttribute("aria-label")).toBe("YouTube");
		expect(document.querySelectorAll(".workout-overlay")).toHaveLength(1);
		expect(overlay.querySelector("iframe")).toBeNull();
		expect(iframe.src).toBe("about:blank");
		expect(browser.open).toHaveBeenCalledWith({ action: "home" }, bounds);
		expect(observer.observe).toHaveBeenCalledWith(content);

		const search = { action: "search", query: "20-minute beginner Pilates" };
		workout.notificationReceived("OPEN_YOUTUBE_PANEL", search);
		expect(browser.open).toHaveBeenLastCalledWith(search, bounds);
		expect(workout.overlay).toBe(overlay);
		const resized = { ...bounds, width: 600 };
		measure.mockReturnValue(resized);
		ResizeObserver.mock.calls[0][0]();
		expect(browser.resize).toHaveBeenCalledExactlyOnceWith(resized);

		calendar.openPanel();
		expect(document.querySelector(".workout-overlay")).toBeNull();
		expect(browser.close).toHaveBeenCalledOnce();
		expect(observer.disconnect).toHaveBeenCalledOnce();
		window.dispatchEvent(new window.Event("resize"));
		expect(browser.resize).toHaveBeenCalledOnce();
	});

	it("opens public YouTube from bare play and routes playback to the active native pane", () => {
		const browser = { open: vi.fn(), control: vi.fn(), close: vi.fn(), onClose: vi.fn() };
		const { document, workout, window } = setupModules({ browser });
		const voice = registerModule(voiceSource, { document, window });
		voice.sendNotification = (notification, payload) => workout.notificationReceived(notification, payload);
		const command = { action: "OPEN_YOUTUBE_PANEL", value: { action: "play" } };
		voice.socketNotificationReceived("VOICE_COMMAND", command);
		const overlay = workout.overlay;
		expect(browser.open).toHaveBeenCalledWith({ action: "play" }, expect.any(Object));
		expect(overlay.getAttribute("aria-label")).toBe("YouTube");
		voice.socketNotificationReceived("VOICE_COMMAND", command);
		expect(browser.open).toHaveBeenCalledTimes(2);
		expect(workout.overlay).toBe(overlay);

		for (const action of ["PAUSE_WORKOUT", "PAUSE_WORKOUT", "RESUME_WORKOUT", "START_VIDEO", "REWIND_WORKOUT", "ADVANCE_WORKOUT", "WORKOUT_VOLUME_UP", "WORKOUT_VOLUME_DOWN"]) {
			voice.socketNotificationReceived("VOICE_COMMAND", action);
		}
		expect(browser.control.mock.calls).toEqual([["pause"], ["pause"], ["play"], ["play"], ["rewind"], ["advance"], ["volume-up"], ["volume-down"]]);

		browser.onClose.mock.calls[0][0]();
		expect(workout.overlay).toBeNull();
		expect(browser.close).not.toHaveBeenCalled();
		voice.socketNotificationReceived("VOICE_COMMAND", command);
		window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
		expect(workout.overlay).toBeNull();
		expect(browser.close).toHaveBeenCalledOnce();
	});

	it("switches from public YouTube to the saved workout when starting a workout explicitly", () => {
		const browser = { open: vi.fn(), close: vi.fn() };
		const { workout, document } = setupModules({ browser });
		workout.notificationReceived("OPEN_YOUTUBE_PANEL", { action: "search", query: "Pilates" });
		workout.notificationReceived("START_WORKOUT");
		const iframe = workout.overlay.querySelector("iframe");
		expect(iframe.src).toContain("/embed/sample");
		expect(browser.close).toHaveBeenCalledOnce();
		expect(document.querySelectorAll(".workout-overlay")).toHaveLength(1);

		workout.notificationReceived("CLOSE_YOUTUBE_PANEL");
		expect(workout.overlay.querySelector("iframe")).toBe(iframe);
	});

	it("shows a live transcript as text and clears the final words after five seconds", () => {
		const { document, window } = setupModules();
		const voice = registerModule(voiceSource, { document, window });
		const timeout = vi.spyOn(window, "setTimeout").mockReturnValue(1);
		voice.socketNotificationReceived("VOICE_FEEDBACK", { state: "listening", text: "<beginner>" });
		const feedback = document.querySelector(".voice-feedback");
		expect(feedback.textContent).toContain("Listening…");
		expect(feedback.textContent).toContain("<beginner>");
		expect(feedback.querySelector("beginner")).toBeNull();
		voice.socketNotificationReceived("VOICE_FEEDBACK", { state: "search", text: "" });
		expect(feedback.textContent).toBe("Say your search");
		voice.socketNotificationReceived("VOICE_FEEDBACK", { state: "heard", text: "beginner Pilates" });
		expect(feedback.textContent).toBe("Heardbeginner Pilates");
		expect(feedback.hidden).toBe(false);
		expect(timeout).toHaveBeenLastCalledWith(expect.any(Function), 5000);
		timeout.mock.calls.at(-1)[0]();
		expect(feedback.hidden).toBe(true);
		expect(feedback.textContent).toBe("Heard");

		voice.socketNotificationReceived("VOICE_FEEDBACK", { state: "assistant-reply", text: "Try a short walk." });
		expect(feedback.textContent).toBe("Assistant answerTry a short walk.");
		expect(feedback.hidden).toBe(false);
	});

	it("targets the current YouTube iframe with transport, seek, and volume commands", async () => {
		const browser = { open: vi.fn() };
		const { workout, window, document } = setupModules({ browser });
		const player = {
			pauseVideo: vi.fn(),
			playVideo: vi.fn(),
			seekTo: vi.fn(),
			getCurrentTime: vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(55).mockReturnValue(115),
			getDuration: vi.fn().mockReturnValue(120),
			getVolume: vi.fn().mockReturnValueOnce(50).mockReturnValueOnce(95).mockReturnValue(5),
			setVolume: vi.fn(),
			isMuted: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
			unMute: vi.fn(),
			destroy: vi.fn()
		};
		const Player = vi.fn(function () { return player; });
		window.YT = { Player };
		workout.notificationReceived("START_VIDEO");
		const iframe = workout.overlay.querySelector("iframe");
		const embed = new URL(iframe.src);
		expect(embed.searchParams.get("enablejsapi")).toBe("1");
		expect(embed.searchParams.get("origin")).toBe(window.location.origin);
		expect(document.activeElement.textContent).toBe("Close");

		workout.notificationReceived("PAUSE_WORKOUT");
		await Promise.resolve();
		expect(Player).toHaveBeenCalledWith(iframe, expect.any(Object));
		expect(player.pauseVideo).not.toHaveBeenCalled();
		Player.mock.calls[0][1].events.onReady({ target: player });
		workout.notificationReceived("PAUSE_WORKOUT");
		expect(player.pauseVideo).toHaveBeenCalledTimes(2);
		expect(player.playVideo).not.toHaveBeenCalled();
		workout.notificationReceived("START_VIDEO");
		expect(player.playVideo).toHaveBeenCalledTimes(1);
		expect(workout.overlay.querySelector("iframe")).toBe(iframe);
		workout.notificationReceived("RESUME_WORKOUT");
		expect(player.playVideo).toHaveBeenCalledTimes(2);
		workout.notificationReceived("OPEN_YOUTUBE_PANEL", { action: "play" });
		expect(player.playVideo).toHaveBeenCalledTimes(3);
		expect(browser.open).not.toHaveBeenCalled();
		expect(workout.overlay.querySelector("iframe")).toBe(iframe);
		workout.notificationReceived("REWIND_WORKOUT");
		workout.notificationReceived("ADVANCE_WORKOUT");
		workout.notificationReceived("ADVANCE_WORKOUT");
		expect(player.seekTo.mock.calls).toEqual([[0, true], [85, true], [120, true]]);
		workout.notificationReceived("WORKOUT_VOLUME_UP");
		workout.notificationReceived("WORKOUT_VOLUME_UP");
		workout.notificationReceived("WORKOUT_VOLUME_DOWN");
		expect(player.setVolume.mock.calls).toEqual([[60], [100], [0]]);
		expect(player.unMute).toHaveBeenCalledTimes(1);
		workout.notificationReceived("STOP_WORKOUT");
		workout.notificationReceived("PAUSE_WORKOUT");
		workout.notificationReceived("WORKOUT_VOLUME_UP");
		expect(player.destroy).toHaveBeenCalledTimes(1);
		expect(player.pauseVideo).toHaveBeenCalledTimes(2);
		expect(player.setVolume).toHaveBeenCalledTimes(3);
	});

	it("plays a saved video or playlist and only selects a result from the visible list", () => {
		const { workout, document, window } = setupModules();
		const voice = registerModule(voiceSource, { document, window });
		voice.sendNotification = (notification, payload) => workout.notificationReceived(notification, payload);
		workout.config.smileUrl = "https://youtu.be/CJn5G_pxESg";
		workout.config.savedWorkouts = { "Morning Pilates": "https://www.youtube.com/playlist?list=PLtest" };
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "PLAY_SAVED_WORKOUT", value: "smile" });
		expect(workout.overlay.querySelector("iframe").src).toContain("/embed/CJn5G_pxESg");
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "PLAY_SAVED_WORKOUT", value: "morning pilates" });
		const playlist = new URL(workout.overlay.querySelector("iframe").src);
		expect(playlist.pathname).toBe("/embed/videoseries");
		expect(playlist.searchParams.get("list")).toBe("PLtest");
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "YOUTUBE_RESULTS",
			value: [
				{ id: "pNqrkGnkUWc", title: "First title" },
				{ id: "CJn5G_pxESg", title: "<b>Second title</b>" }
			] });
		expect([...document.querySelectorAll(".workout-search-results button")].map((button) => button.textContent))
			.toEqual(["First title", "<b>Second title</b>"]);
		expect(workout.overlay.querySelector("b")).toBeNull();
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "PLAY_YOUTUBE_RESULT", value: 3 });
		expect(workout.overlay.querySelector("ol")).not.toBeNull();
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "PLAY_YOUTUBE_RESULT", value: 2 });
		const iframe = workout.overlay.querySelector("iframe");
		expect(iframe.src).toContain("/embed/CJn5G_pxESg");
		voice.socketNotificationReceived("VOICE_COMMAND", { action: "PLAY_YOUTUBE_RESULT", value: 1 });
		expect(workout.overlay.querySelector("iframe")).toBe(iframe);
	});
});
