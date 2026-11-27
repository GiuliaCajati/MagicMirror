import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

describe("saved workout volume", () => {
	it("confirms commands against the iframe player's asynchronous volume state", async () => {
		const register = vi.fn();
		runInNewContext(readFileSync(new URL("../../../../modules/workout/workout.js", import.meta.url), "utf8"), {
			Module: { register },
			window: { setTimeout }
		});
		const [, workout] = register.mock.calls[0];
		let volume = 40;
		let muted = true;
		const player = {
			getVolume: () => volume,
			isMuted: () => muted,
			setVolume: vi.fn((value) => { setTimeout(() => { volume = value; }, 10); }),
			unMute: vi.fn(() => { setTimeout(() => { muted = false; }, 10); })
		};
		workout.playback = { ready: true, player };
		workout.sendNotification = vi.fn();
		workout.notificationReceived("WORKOUT_VOLUME_SET", { value: 60, requestId: "set" });

		expect(workout.sendNotification).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(workout.sendNotification).toHaveBeenLastCalledWith(
			"WORKOUT_VOLUME_REPORT", { requestId: "set", volume: 60, muted: false, changed: true }
		));
		workout.notificationReceived("WORKOUT_VOLUME_STATUS", { requestId: "status" });
		expect(workout.sendNotification).toHaveBeenLastCalledWith(
			"WORKOUT_VOLUME_REPORT", { requestId: "status", volume: 60, muted: false, changed: false }
		);
	});
});
