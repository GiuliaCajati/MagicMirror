const { spawn } = require("node:child_process");

const width = 256;
const height = 192;
const framesPerSecond = 4;
const luminanceBytes = width * height;
const columns = 8;
const rows = 6;
const settlingMs = 3500;

function cameraCapture (camera) {
	if (camera === "rpicam") {
		return {
			command: "rpicam-vid",
			args: ["--nopreview", "--timeout", "0", "--codec", "yuv420", "--width", String(width), "--height", String(height), "--framerate", String(framesPerSecond), "--flush", "--output", "-"],
			frameBytes: luminanceBytes * 3 / 2
		};
	}
	if (!/^\/dev\/(?:video\d+|v4l\/by-(?:id|path)\/[\w.:+-]+)$/.test(camera)) return null;
	return {
		command: "ffmpeg",
		args: ["-nostdin", "-hide_banner", "-loglevel", "error", "-f", "video4linux2", "-video_size", "320x240", "-i", camera,
			"-an", "-vf", `fps=${framesPerSecond},scale=${width}:${height}`, "-pix_fmt", "gray", "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", "pipe:1"],
		frameBytes: luminanceBytes
	};
}

function sampleLuminance (frame) {
	const samples = new Float32Array(columns * rows);
	const blockWidth = width / columns;
	const blockHeight = height / rows;
	const sampleCount = blockWidth * blockHeight / 4;
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			let sum = 0;
			for (let y = 0; y < blockHeight; y += 2) {
				const offset = (row * blockHeight + y) * width + column * blockWidth;
				for (let x = 0; x < blockWidth; x += 2) sum += frame[offset + x];
			}
			samples[row * columns + column] = sum / sampleCount;
		}
	}
	return samples;
}

function motionDetector (now) {
	let settledAt;
	let background;
	let consecutive = 0;
	return (frame) => {
		const timestamp = now();
		settledAt ??= timestamp + settlingMs;
		if (timestamp < settledAt) return false;

		const samples = sampleLuminance(frame);
		if (!background) {
			background = samples;
			return false;
		}

		const differences = samples.map((value, index) => value - background[index]);
		const ordered = differences.toSorted();
		const brightnessShift = (ordered[ordered.length / 2 - 1] + ordered[ordered.length / 2]) / 2;
		const changed = differences.filter((difference) => Math.abs(difference - brightnessShift) >= 16).length;
		// Allow a localized change to persist across frames. A shift affecting most
		// of the image is more likely the panel or camera exposure changing.
		if (Math.abs(brightnessShift) < 16 && changed >= 4 && changed <= differences.length * 0.65) {
			return ++consecutive >= 2;
		}
		consecutive = 0;
		background = Math.abs(brightnessShift) >= 16 || changed > differences.length * 0.65
			? samples
			: background.map((value, index) => (7 * value + samples[index]) / 8);
		return false;
	};
}

function createMotionWake ({ camera, wake, warn = () => {}, launch = spawn, now = () => performance.now() }) {
	const source = typeof camera === "string" && camera.trim();
	const settings = source ? cameraCapture(source) : null;
	if (source && !settings) warn("Set the motion camera to a local video device or rpicam.");
	let capture;
	let requested = false;

	function start () {
		if (!settings) return;
		requested = true;
		if (capture) return;
		let child;
		try {
			child = launch(settings.command, settings.args, { stdio: ["ignore", "pipe", "pipe"] });
		} catch (error) {
			requested = false;
			warn(`Camera motion wake stopped: ${error.message}`);
			return;
		}
		const current = { child, stopping: false };
		capture = current;
		const frame = Buffer.allocUnsafe(settings.frameBytes);
		const detectsMotion = motionDetector(now);
		let filled = 0;
		let diagnostic = "";
		child.stderr.on("data", (chunk) => { diagnostic = (diagnostic + chunk.toString()).slice(-1000); });
		child.stdout.on("data", (chunk) => {
			for (let offset = 0; offset < chunk.length && !current.stopping;) {
				const end = Math.min(chunk.length, offset + frame.length - filled);
				filled += chunk.copy(frame, filled, offset, end);
				offset = end;
				if (filled !== frame.length) continue;
				filled = 0;
				if (detectsMotion(frame)) {
					stop();
					wake();
				}
			}
		});
		child.once("error", (error) => { diagnostic = error.message; });
		child.once("close", () => {
			capture = null;
			if (!requested) return;
			if (current.stopping) return start();
			requested = false;
			warn(`Camera motion wake stopped${diagnostic.trim() ? `: ${diagnostic.trim()}` : "."}`);
		});
	}

	function stop () {
		requested = false;
		if (capture && !capture.stopping) {
			capture.stopping = true;
			capture.child.kill("SIGTERM");
		}
	}

	return { start, stop };
}

module.exports = { createMotionWake };
