import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import display from "../../../../modules/voice-commands/display-idle";

const { checkDisplay, createDisplayPower, DisplayIdle, displaySettings, restoreDisplayRotation } = display;

describe("display idle timer", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("defaults to five minutes and wakes without restarting the timer owner", async () => {
		const setPower = vi.fn().mockResolvedValue(undefined);
		const onState = vi.fn();
		const idle = new DisplayIdle({ setPower, onState });
		await idle.start();
		await vi.advanceTimersByTimeAsync(299_999);
		expect(setPower.mock.calls).toEqual([[true]]);
		await vi.advanceTimersByTimeAsync(1);
		expect(idle.asleep).toBe(true);
		expect(onState.mock.calls).toEqual([[true]]);
		await idle.activity();
		expect(setPower.mock.calls).toEqual([[true], [false], [true]]);
		expect(onState.mock.calls).toEqual([[true], [false]]);
		await idle.stop();
	});

	it("gives a complete idle period after the final activity or inhibitor", async () => {
		const setPower = vi.fn().mockResolvedValue(undefined);
		const idle = new DisplayIdle({ setPower, idleSeconds: 10 });
		await idle.start();
		await vi.advanceTimersByTimeAsync(9_000);
		await idle.activity();
		await vi.advanceTimersByTimeAsync(9_000);
		expect(setPower.mock.calls).toEqual([[true]]);
		await idle.setInhibited("workout", true);
		await idle.setInhibited("dot", true);
		await vi.advanceTimersByTimeAsync(20_000);
		await idle.setInhibited("workout", false);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(setPower.mock.calls).toEqual([[true]]);
		await idle.setInhibited("dot", false);
		await vi.advanceTimersByTimeAsync(9_999);
		await idle.setInhibited("dot", false);
		await vi.advanceTimersByTimeAsync(1);
		expect(setPower.mock.calls).toEqual([[true], [false]]);
		await idle.stop();
		expect(setPower.mock.calls).toEqual([[true], [false], [true]]);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(setPower).toHaveBeenCalledTimes(3);
	});

	it("serializes wake behind a pending standby and skips publishing the stale sleep", async () => {
		const standby = Promise.withResolvers();
		const setPower = vi.fn(async (on) => { if (!on) await standby.promise; });
		const onState = vi.fn();
		const idle = new DisplayIdle({ setPower, onState, idleSeconds: 10 });
		await idle.start();
		await vi.advanceTimersByTimeAsync(10_000);
		const awake = idle.activity();
		expect(setPower.mock.calls).toEqual([[true], [false]]);
		standby.resolve();
		await awake;
		expect(setPower.mock.calls).toEqual([[true], [false], [true]]);
		expect(onState).not.toHaveBeenCalled();
		await idle.stop();
	});

	it("checks current media activity before standby and rejects an obsolete idle deadline", async () => {
		const refresh = Promise.withResolvers();
		const beforeStandby = vi.fn().mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(false).mockResolvedValue(true);
		const setPower = vi.fn().mockResolvedValue(undefined);
		const idle = new DisplayIdle({ idleSeconds: 10, setPower, beforeStandby });
		await idle.start();
		await vi.advanceTimersByTimeAsync(10_000);
		const awake = idle.activity();
		await vi.advanceTimersByTimeAsync(10_000);
		refresh.resolve(true);
		await awake;
		await vi.advanceTimersByTimeAsync(0);
		expect(setPower.mock.calls).toEqual([[true]]);
		expect(beforeStandby).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(setPower.mock.calls).toEqual([[true], [false]]);
		await idle.stop();
	});

	it("leaves the screen awake when the standby check adds an inhibitor", async () => {
		const setPower = vi.fn().mockResolvedValue(undefined);
		const idle = new DisplayIdle({
			idleSeconds: 10,
			setPower,
			beforeStandby: () => { idle.setInhibited("video", true); }
		});
		await idle.start();
		await vi.advanceTimersByTimeAsync(10_001);
		expect(setPower.mock.calls).toEqual([[true]]);
		await idle.stop();
	});

	it("keeps the reported power state tied to verified standby and wake", async () => {
		const failure = new Error("Power verification failed");
		const setPower = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure).mockResolvedValue(undefined);
		const onState = vi.fn();
		const onError = vi.fn();
		const idle = new DisplayIdle({ idleSeconds: 10, setPower, onState, onError });
		await idle.start();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(onError).toHaveBeenCalledWith(failure);
		expect(setPower.mock.calls).toEqual([[true], [false], [true]]);
		expect(onState).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(10_000);
		setPower.mockRejectedValueOnce(failure);
		await idle.activity();
		expect(idle.asleep).toBe(true);
		expect(onState.mock.calls).toEqual([[true]]);
		await idle.activity();
		expect(idle.asleep).toBe(false);
		expect(onState.mock.calls).toEqual([[true], [false]]);
		await idle.stop();
	});
});

describe("Wayland display standby", () => {
	const env = { XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-1" };
	const output = (name, mode = "on") => ({ output: name, "power-mode": mode });
	const result = (value) => ({ stdout: JSON.stringify(value) });

	it("supports the Pi’s ten-second test and an explicit HDMI output", () => {
		expect(displaySettings({}, "linux")).toMatchObject({ idleSeconds: 300 });
		expect(displaySettings({ MM_DISPLAY_IDLE_SECONDS: "10", MM_DISPLAY_OUTPUT: " HDMI-A-2 " }, "linux"))
			.toMatchObject({ idleSeconds: 10, output: "HDMI-A-2" });
		expect(displaySettings({ MM_DISPLAY_IDLE_SECONDS: "-10" }, "linux")).toMatchObject({ idleSeconds: 300 });
		expect(displaySettings({ MM_DISPLAY_IDLE_SECONDS: "0" }, "linux")).toBeNull();
		expect(displaySettings({}, "darwin")).toBeNull();
	});

	it("requires an exact output when more than one HDMI display is present", async () => {
		const run = vi.fn().mockResolvedValue(result([output("HDMI-A-1"), output("HDMI-A-2", "off")]));
		await expect(checkDisplay({ env, run })).rejects.toThrow("MM_DISPLAY_OUTPUT");
		await expect(checkDisplay({ env, run, output: "HDMI-A-2" })).resolves.toEqual({ output: "HDMI-A-2", on: false });
		await expect(checkDisplay({ env, run, output: "*" })).rejects.toThrow("Could not read the power mode");
		expect(run.mock.calls.map(([, args]) => args)).toEqual([["--json"], ["--json"], ["--json"]]);
	});

	it("uses compositor power mode for one HDMI output and verifies each change", async () => {
		let mode = "on";
		const run = vi.fn((_command, args) => {
			if (args.length === 1) return result([output("DP-1"), output("HDMI-A-2", mode)]);
			mode = args[1].slice(2);
			return result({ errors: [] });
		});
		const setPower = createDisplayPower({ env, run });
		await setPower(true);
		await setPower(false);
		await setPower(true);
		expect(run.mock.calls.map(([command]) => command)).toEqual(Array(7).fill("wlopm"));
		expect(run.mock.calls.map(([, args]) => args)).toEqual([
			["--json"],
			["--json"],
			["--json", "--off", "HDMI-A-2"],
			["--json"],
			["--json"],
			["--json", "--on", "HDMI-A-2"],
			["--json"]
		]);
		expect(run.mock.calls[2][2]).toMatchObject({ env, timeout: 3000 });
	});

	it("restores portrait rotation when already on and after verifying HDMI wake", async () => {
		let mode = "on";
		const run = vi.fn((command, args) => {
			if (command === "wlr-randr") return { stdout: "" };
			if (args.length === 1) return result([output("HDMI-A-1", mode)]);
			mode = args[1].slice(2);
			return result({ errors: [] });
		});
		const restoreRotation = (output) => restoreDisplayRotation({ output, transform: "90", env, run });
		const setPower = createDisplayPower({ env, run, restoreRotation });
		await setPower(true);
		await setPower(false);
		await setPower(true);
		const rotate = ["wlr-randr", ["--output", "HDMI-A-1", "--transform", "90"]];
		expect(run.mock.calls.map(([command, args]) => [command, args])).toEqual([
			["wlopm", ["--json"]],
			rotate,
			["wlopm", ["--json"]],
			["wlopm", ["--json", "--off", "HDMI-A-1"]],
			["wlopm", ["--json"]],
			["wlopm", ["--json"]],
			["wlopm", ["--json", "--on", "HDMI-A-1"]],
			["wlopm", ["--json"]],
			rotate
		]);
		expect(run.mock.calls[8][2]).toMatchObject({ env, timeout: 3000 });
	});

	it("detects an operation error even when wlopm exits successfully", async () => {
		const run = vi.fn().mockResolvedValueOnce(result([output("HDMI-A-1")]))
			.mockResolvedValueOnce(result({ errors: [{ error: "setting power mode failed" }] }));
		await expect(createDisplayPower({ env, run })(false)).rejects.toThrow("setting power mode failed");
	});

	it("requires the compositor to report the requested power state", async () => {
		const run = vi.fn().mockResolvedValueOnce(result([output("HDMI-A-1")]))
			.mockResolvedValueOnce(result({ errors: [] }))
			.mockResolvedValueOnce(result([output("HDMI-A-1")]));
		await expect(createDisplayPower({ env, run })(false)).rejects.toThrow("Wayland did not report HDMI-A-1 off");
	});
});
