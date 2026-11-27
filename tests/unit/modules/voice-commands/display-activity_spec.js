import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

/**
 * Load the mirror renderer without connecting a live MagicMirror server.
 * @returns {object} Voice module, local DOM and clock adjustment.
 */
function makeRenderer () {
	const { window } = new JSDOM("<!doctype html>");
	const { document, MutationObserver } = window;
	const register = vi.fn();
	let now = 0;
	runInNewContext(readFileSync(new URL("../../../../modules/voice-commands/voice-commands.js", import.meta.url), "utf8"), {
		Module: { register }, window, document, MutationObserver, performance: { now: () => now }
	});
	const [, voice] = register.mock.calls[0];
	voice.sendSocketNotification = vi.fn();
	voice.start();
	return { voice, window, tick: (time) => { now += time; } };
}

describe("mirror display activity", () => {
	it("reports genuine key, pointer and wheel interactions while throttling noise", () => {
		const { voice, window, tick } = makeRenderer();
		try {
			window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "A" }));
			voice.reportDisplayActivity({ type: "keydown", isTrusted: true, repeat: true });
			voice.reportDisplayActivity({ type: "pointermove", isTrusted: true, clientX: 0, clientY: 0 });
			voice.reportDisplayActivity({ type: "pointermove", isTrusted: true, clientX: 2, clientY: 1 });
			expect(voice.sendSocketNotification).not.toHaveBeenCalled();

			voice.reportDisplayActivity({ type: "pointermove", isTrusted: true, clientX: 7, clientY: 0 });
			voice.reportDisplayActivity({ type: "pointerdown", isTrusted: true });
			expect(voice.sendSocketNotification).toHaveBeenCalledExactlyOnceWith("DISPLAY_ACTIVITY");
			tick(500);
			voice.reportDisplayActivity({ type: "wheel", isTrusted: true });
			expect(voice.sendSocketNotification).toHaveBeenCalledTimes(2);
		} finally {
			window.close();
		}
	});

	it("keeps workout sessions separate from idle YouTube and releases a removed video", async () => {
		const { voice, window } = makeRenderer();
		try {
			const { document } = window;
			voice.notificationReceived("WORKOUT_PANEL_OPEN");
			expect(voice.sendSocketNotification).toHaveBeenCalledExactlyOnceWith("VOICE_SCREEN", "workout");
			voice.notificationReceived("WORKOUT_DISPLAY_STATE", { workout: true, playing: false }, { name: "workout" });
			expect(voice.sendSocketNotification).toHaveBeenCalledWith("DISPLAY_INHIBITOR", { name: "workout", active: true });
			voice.notificationReceived("WORKOUT_DISPLAY_STATE", { workout: false, playing: true }, { name: "workout" });
			expect(voice.sendSocketNotification).toHaveBeenCalledWith("DISPLAY_INHIBITOR", { name: "workout", active: false });
			expect(voice.sendSocketNotification).toHaveBeenLastCalledWith("DISPLAY_INHIBITOR", { name: "mirror-video", active: true });

			const video = document.createElement("video");
			Object.defineProperties(video, { paused: { value: false }, readyState: { value: 3 } });
			document.body.append(video);
			video.dispatchEvent(new window.Event("playing"));
			const calls = voice.sendSocketNotification.mock.calls.length;
			voice.notificationReceived("WORKOUT_DISPLAY_STATE", { workout: false, playing: false }, { name: "workout" });
			expect(voice.sendSocketNotification).toHaveBeenCalledTimes(calls);
			video.remove();
			await Promise.resolve();
			expect(voice.sendSocketNotification).toHaveBeenLastCalledWith("DISPLAY_INHIBITOR", { name: "mirror-video", active: false });
		} finally {
			window.close();
		}
	});
});
