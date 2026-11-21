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
});
