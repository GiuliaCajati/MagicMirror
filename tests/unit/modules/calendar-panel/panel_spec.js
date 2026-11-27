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
 * @returns {object} The modules and test DOM.
 */
function setupModules () {
	dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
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
	return { calendar, workout, window: dom.window, document: dom.window.document };
}

/**
	* Return sample data shaped like the built-in calendar event notification.
 * @param {string} title Event title.
 * @returns {Array<object>} One sample event.
 */
function eventPayload (title = "Planning") {
	const start = new Date();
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

	it("opens public YouTube from the workout toolbar and retains the embedded player", () => {
		const { workout } = setupModules();
		workout.sendSocketNotification = vi.fn();
		workout.getDom().querySelector(".workout-button").click();
		const iframe = workout.overlay.querySelector("iframe");
		const button = [...workout.overlay.querySelectorAll("button")].find((control) => control.textContent === "Open YouTube");
		button.click();
		expect(workout.sendSocketNotification).toHaveBeenCalledWith("OPEN_PUBLIC_YOUTUBE");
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
		const { workout, window, document } = setupModules();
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
