import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../../../../modules/voice-commands/workout-timer.js", import.meta.url), "utf8");

describe("Giulia’s workout timer", () => {
	let window;
	let timer;
	let active;
	let chime;

	beforeEach(() => {
		vi.useFakeTimers();
		({ window } = new JSDOM("<!doctype html>"));
		window.setInterval = setInterval;
		window.clearInterval = clearInterval;
		runInNewContext(source, { window, document: window.document, Date });
		active = vi.fn();
		chime = vi.fn(() => true);
		timer = new window.WorkoutTimer({ onActive: active, playRemoteChime: chime });
	});

	afterEach(() => {
		timer.close();
		window.close();
		vi.useRealTimers();
	});

	it("runs ten 45-second rounds and a final 30-second round", () => {
		timer.button.click();
		expect(timer.countdown.textContent).toBe("0:45");
		expect(timer.total.textContent).toBe("8:00 total left");
		expect(timer.roundLabel.textContent).toBe("Round 1 of 11");

		vi.advanceTimersByTime(45_000);
		expect(chime).toHaveBeenCalledTimes(1);
		expect(timer.roundLabel.textContent).toBe("Round 2 of 11");
		expect(timer.countdown.textContent).toBe("0:45");

		vi.advanceTimersByTime(9 * 45_000);
		expect(chime).toHaveBeenCalledTimes(10);
		expect(timer.roundLabel.textContent).toBe("Round 11 of 11");
		expect(timer.countdown.textContent).toBe("0:30");
		expect(timer.total.textContent).toBe("0:30 total left");

		vi.advanceTimersByTime(30_000);
		expect(chime).toHaveBeenCalledTimes(11);
		expect(timer.display.hidden).toBe(true);
		expect(timer.caption.textContent).toBe("Workout complete!");
		expect(active.mock.calls).toEqual([[true], [false]]);
	});

	it("keeps the same deadline after a repeated start and cancels future cues when stopped", () => {
		timer.start();
		vi.advanceTimersByTime(5_000);
		timer.start();
		expect(timer.countdown.textContent).toBe("0:40");
		expect(active).toHaveBeenCalledExactlyOnceWith(true);

		timer.button.click();
		vi.advanceTimersByTime(8 * 60_000);
		expect(chime).not.toHaveBeenCalled();
		expect(timer.button.textContent).toBe("Start Workout Timer");
		expect(active).toHaveBeenLastCalledWith(false);
	});
});
