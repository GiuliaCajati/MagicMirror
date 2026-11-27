import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const watch = "https://www.youtube.com/watch?v=pNqrkGnkUWc";

/**
 * Load the workout UI with a local, controllable iframe player.
 * @returns {object} Workout module, window and player event helper.
 */
function makeWorkout () {
	const { window } = new JSDOM("<!doctype html>", { url: "http://localhost:8080" });
	const register = vi.fn();
	runInNewContext(readFileSync(new URL("../../../../modules/workout/workout.js", import.meta.url), "utf8"), {
		Module: { register }, window, document: window.document, URL, Log: { error: vi.fn() }
	});
	const [, workout] = register.mock.calls[0];
	let currentEvents;
	workout.config = { url: watch };
	workout.sendNotification = vi.fn();
	class Player {
		constructor (_iframe, { events }) {
			currentEvents = events;
			this.destroy = vi.fn();
		}
	}
	workout.loadYouTubeAPI = () => Promise.resolve({ Player, PlayerState: { PLAYING: 1, ENDED: 0 } });
	return { workout, window, changeState: (data) => currentEvents.onStateChange({ data }) };
}

describe("workout display protection", () => {
	it("protects an open workout while paused and releases it when playback ends or the overlay closes", async () => {
		const { workout, window, changeState } = makeWorkout();
		try {
			workout.openOverlay();
			await Promise.resolve();
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: true, playing: false });
			changeState(1);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: true, playing: true });
			changeState(2);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: true, playing: false });
			changeState(0);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: false, playing: false });
			changeState(1);
			workout.closeOverlay();
			expect(workout.sendNotification.mock.calls.filter(([name]) => name === "WORKOUT_DISPLAY_STATE").at(-1))
				.toEqual(["WORKOUT_DISPLAY_STATE", { workout: false, playing: false }]);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_PANEL_CLOSED");
			changeState(1);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_PANEL_CLOSED");
		} finally {
			window.close();
		}
	});

	it("protects a regular YouTube search result only while its video plays", async () => {
		const { workout, window, changeState } = makeWorkout();
		try {
			workout.showSearchResults([{ id: "pNqrkGnkUWc", title: "Video" }]);
			workout.playSearchResult(1);
			await Promise.resolve();
			expect(workout.sendNotification).not.toHaveBeenCalledWith("WORKOUT_DISPLAY_STATE", expect.anything());
			changeState(1);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: false, playing: true });
			changeState(2);
			expect(workout.sendNotification).toHaveBeenLastCalledWith("WORKOUT_DISPLAY_STATE", { workout: false, playing: false });
		} finally {
			window.close();
		}
	});
});
