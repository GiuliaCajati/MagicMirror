import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import MotionWake from "../../../../modules/voice-commands/motion-wake";

const { createMotionWake } = MotionWake;
const width = 256;
const height = 192;
const greyBytes = width * height;

/**
 * Make an in-memory grayscale scene with optional movement in one corner.
 * @param {number} brightness Background luminance.
 * @param {boolean} person Whether to brighten a patch of the scene.
 * @returns {Buffer} A synthetic camera frame.
 */
function scene (brightness, person = false) {
	const frame = Buffer.alloc(greyBytes, brightness);
	if (person) {
		for (let y = 32; y < 96; y++) frame.fill(brightness + 80, y * width + 32, y * width + 96);
	}
	return frame;
}

/**
 * Create a motion worker with a fake subprocess and clock.
 * @param {string | null} camera Configured camera source.
 * @returns {object} Worker, events and observations for the test.
 */
function setup (camera = "/dev/video0") {
	const children = [];
	const launch = vi.fn(() => {
		const child = new EventEmitter();
		child.stdout = new EventEmitter();
		child.stderr = new EventEmitter();
		child.kill = vi.fn();
		children.push(child);
		return child;
	});
	const wake = vi.fn();
	const warn = vi.fn();
	let time = 0;
	const worker = createMotionWake({ camera, wake, warn, launch, now: () => time });
	return {
		worker,
		wake,
		warn,
		launch,
		children,
		frame (data, timestamp) {
			time = timestamp;
			children.at(-1).stdout.emit("data", data);
		}
	};
}

describe("camera motion wake", () => {
	it("is opt-in and accepts only local camera sources", () => {
		const disabled = setup(null);
		disabled.worker.start();
		expect(disabled.launch).not.toHaveBeenCalled();
		expect(disabled.warn).not.toHaveBeenCalled();
		const invalid = setup("https://example.test/camera");
		invalid.worker.start();
		expect(invalid.launch).not.toHaveBeenCalled();
		expect(invalid.warn).toHaveBeenCalledOnce();
	});

	it("takes a single low-resolution frame stream through a local pipe", () => {
		const { worker, launch, children } = setup("/dev/v4l/by-id/usb-camera-video-index0");
		expect(launch).not.toHaveBeenCalled();
		worker.start();
		worker.start();
		expect(launch).toHaveBeenCalledExactlyOnceWith("ffmpeg", expect.arrayContaining(["/dev/v4l/by-id/usb-camera-video-index0", "fps=4,scale=256:192", "gray", "pipe:1"]), {
			stdio: ["ignore", "pipe", "pipe"]
		});
		worker.stop();
		expect(children[0].kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
	});

	it("ignores the settling period and brightness shifts, then wakes for sustained motion", () => {
		const { worker, frame, wake, children } = setup();
		worker.start();
		frame(scene(140), 0);
		frame(scene(80, true), 1000);
		frame(scene(55, true), 3000);
		frame(scene(50), 3500);
		frame(scene(80), 3750);
		frame(scene(85), 4000);
		frame(scene(85, true), 4250);
		frame(scene(85), 4500);
		expect(wake).not.toHaveBeenCalled();
		frame(scene(85, true).subarray(0, 997), 4750);
		frame(scene(85, true).subarray(997), 4750);
		expect(wake).not.toHaveBeenCalled();
		wake.mockImplementation(() => expect(children[0].kill).toHaveBeenCalled());
		frame(scene(85, true), 5000);
		expect(wake).toHaveBeenCalledOnce();
		frame(scene(85, true), 5250);
		expect(wake).toHaveBeenCalledOnce();
	});

	it("can use the Pi camera without a preview and ignores color-plane changes", () => {
		const { worker, launch, frame, wake } = setup("rpicam");
		worker.start();
		expect(launch).toHaveBeenCalledWith("rpicam-vid", expect.arrayContaining(["--nopreview", "--codec", "yuv420", "--framerate", "4", "--output", "-"]), {
			stdio: ["ignore", "pipe", "pipe"]
		});
		const luma = scene(50);
		frame(Buffer.concat([luma, Buffer.alloc(greyBytes / 2, 128)]), 0);
		frame(Buffer.concat([luma, Buffer.alloc(greyBytes / 2, 128)]), 3500);
		frame(Buffer.concat([luma, Buffer.alloc(greyBytes / 2, 250)]), 3750);
		frame(Buffer.concat([luma, Buffer.alloc(greyBytes / 2, 220)]), 4000);
		expect(wake).not.toHaveBeenCalled();
		frame(Buffer.concat([scene(50, true), Buffer.alloc(greyBytes / 2, 128)]), 4250);
		frame(Buffer.concat([scene(50, true), Buffer.alloc(greyBytes / 2, 128)]), 4500);
		expect(wake).toHaveBeenCalledOnce();
	});

	it("waits for the previous capture to close before acquiring the camera again", () => {
		const { worker, launch, children, warn } = setup();
		worker.start();
		worker.stop();
		worker.start();
		expect(launch).toHaveBeenCalledOnce();
		children[0].emit("close", null, "SIGTERM");
		expect(launch).toHaveBeenCalledTimes(2);
		worker.stop();
		children[1].emit("close", null, "SIGTERM");
		expect(warn).not.toHaveBeenCalled();
	});

	it("reports an unavailable or busy camera and leaves voice wake available", () => {
		const { worker, children, launch, wake, warn } = setup();
		worker.start();
		children[0].stderr.emit("data", Buffer.from("Device or resource busy\n"));
		children[0].emit("close", 1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("Device or resource busy"));
		expect(wake).not.toHaveBeenCalled();
		worker.start();
		children[1].emit("error", new Error("spawn ffmpeg ENOENT"));
		children[1].emit("close", -2);
		expect(launch).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("spawn ffmpeg ENOENT"));
	});
});
