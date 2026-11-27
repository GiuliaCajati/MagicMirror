import { describe, expect, it } from "vitest";
import DisplayCall from "../../../../modules/voice-commands/display-call";

const { hasActiveBrowserCall } = DisplayCall;

const node = (mediaClass, state, name, binary = name) => ({
	type: "PipeWire:Interface:Node",
	info: { state, props: { "media.class": mediaClass, "application.name": name, "application.process.binary": binary } }
});

describe("display call activity", () => {
	it("recognizes an active Chromium microphone or a Dot camera stream", () => {
		expect(hasActiveBrowserCall([node("Stream/Input/Audio", "running", "Chrome input", "chromium")])).toBe(true);
		expect(hasActiveBrowserCall([node("Stream/Input/Video", "running", "Dot")])).toBe(true);
	});

	it("ignores idle recording streams, the mirror microphone, playback and physical sources", () => {
		expect(hasActiveBrowserCall([
			node("Stream/Input/Audio", "idle", "Chrome input", "chromium"),
			node("Stream/Input/Audio", "running", "MagicMirror Voice", "parec"),
			node("Stream/Input/Audio", "running", "magicmirror-voice-commands", "pw-record"),
			node("Stream/Output/Audio", "running", "Chromium"),
			node("Audio/Source", "running", "reSpeaker")
		])).toBe(false);
	});
});
