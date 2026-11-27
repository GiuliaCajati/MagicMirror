import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const fs = require("node:fs");

const helperPath = require.resolve("../../../../modules/workout/browser-environment.js");
let readDirectory;
let browserEnvironment;

beforeEach(() => {
	readDirectory = vi.spyOn(fs, "readdirSync");
	delete require.cache[helperPath];
	({ browserEnvironment } = require(helperPath));
});

afterEach(() => vi.restoreAllMocks());

describe("Pi Chromium environment", () => {
	it.each([["WAYLAND_DISPLAY", "wayland-3"], ["DISPLAY", ":0"]])("preserves an explicit %s from a desktop terminal", (name, display) => {
		const inherited = { [name]: display, XDG_RUNTIME_DIR: "/run/user/1000" };
		expect(browserEnvironment(inherited)).toEqual(inherited);
		expect(readDirectory).not.toHaveBeenCalled();
	});

	it("selects an existing local Wayland socket for the same-user SSH session", () => {
		const inherited = { SSH_CONNECTION: "fixture" };
		const runtime = `/run/user/${process.getuid()}`;
		readDirectory.mockReturnValue([
			{ name: "wayland-0", isSocket: () => false },
			{ name: "pipewire-0", isSocket: () => true },
			{ name: "wayland-1", isSocket: () => true }
		]);
		expect(browserEnvironment(inherited)).toMatchObject({ ...inherited, XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: "wayland-1" });
		expect(readDirectory).toHaveBeenCalledWith(runtime, { withFileTypes: true });
		expect(inherited).toEqual({ SSH_CONNECTION: "fixture" });
	});

	it("leaves the display unset when the desktop session is unavailable", () => {
		const runtime = "/run/user/1000";
		readDirectory.mockImplementation(() => { throw new Error("No runtime directory"); });
		const env = browserEnvironment({ XDG_RUNTIME_DIR: runtime });
		expect(env.WAYLAND_DISPLAY).toBeUndefined();
		expect(env.DISPLAY).toBeUndefined();
		expect(readDirectory).toHaveBeenCalledWith(runtime, { withFileTypes: true });
	});
});
