import { describe, expect, it } from "vitest";
import VoiceCommands from "../../../../modules/voice-commands/command-matcher";

const { commandGrammar, interpretUtterance, matchCommand } = VoiceCommands;

describe("mirror voice commands", () => {
	it.each([
		["Open calendar", "OPEN_CALENDAR"],
		["Hey mirror, please show me my calendar!", "OPEN_CALENDAR"],
		["Hey Magic, close my calendar", "CLOSE_CALENDAR"],
		["hide the calendar please", "CLOSE_CALENDAR"],
		["Start my workout", "START_WORKOUT"],
		["play the work out", "START_WORKOUT"],
		["stop workout", "STOP_WORKOUT"],
		["open calender", "OPEN_CALENDAR"],
		["close colander", "CLOSE_CALENDAR"],
		["start me workot", "START_WORKOUT"],
		["start my workouts", "START_WORKOUT"],
		["close wokrout", "STOP_WORKOUT"],
		["Hey Magic, pause my workout", "PAUSE_WORKOUT"],
		["Hey Magic, pause", "PAUSE_WORKOUT"],
		["Hey Magic, pause video", "PAUSE_WORKOUT"],
		["Hey Magic, start video", "START_VIDEO"],
		["Hey Magic, play the video", "START_VIDEO"],
		["Hey Magic, resume my workout", "RESUME_WORKOUT"],
		["Hey Magic, volume up", "WORKOUT_VOLUME_UP"],
		["Hey Magic, volume down", "WORKOUT_VOLUME_DOWN"],
		["Hey Magic, put volume up", "WORKOUT_VOLUME_UP"],
		["Hey Magic, turn down the volume", "WORKOUT_VOLUME_DOWN"],
		["Hey Mirror, keep playing", "RESUME_WORKOUT"],
		["Hey Magic, go back 30 seconds", "REWIND_WORKOUT"],
		["Hey Magic, skip ahead thirty seconds", "ADVANCE_WORKOUT"],
		["Hey Magic, open you tube", "OPEN_YOUTUBE"]
	])("maps %j to %s", (phrase, command) => {
		expect(matchCommand(phrase)).toBe(command);
	});

	it.each([
		"",
		"workout",
		"don't start my workout",
		"[unk] open calendar",
		"open calendar [unk]",
		"I should open the calendar",
		"open the calendar tomorrow",
		"open calculator",
		"start the car",
		"start calendar",
		"stop the walkout"
	])("ignores %j", (phrase) => {
		expect(matchCommand(phrase)).toBeNull();
	});

	it("accepts an uncertain target but rejects an uncertain action", () => {
		const words = [{ word: "start", conf: 0.9 }, { word: "workot", conf: 0.4 }];
		expect(matchCommand("hey mirror start my workot", words)).toBe("START_WORKOUT");
		expect(matchCommand("start work out", [{ word: "start", conf: 0.69 }])).toBeNull();
	});

	it("includes every action and lets the recognizer report unrelated speech", () => {
		const phrases = [
			"open calendar",
			"close calendar",
			"start my workout",
			"close the workout",
			"[unk]",
			"hey magic search you tube for [unk]",
			"hey magic search for [unk]",
			"hey magic phone a friend",
			"hey magic pause my workout",
			"hey magic start video",
			"hey magic volume down",
			"hey mirror keep playing"
		];
		expect(commandGrammar).toEqual(expect.arrayContaining(phrases));
	});

	it.each([
		["Hey Magic, search YouTube for 20-minute beginner Pilates", "SEARCH_YOUTUBE", "20-minute beginner Pilates"],
		["search you tube for twenty minute beginner pilates with no equipment", "SEARCH_YOUTUBE", "twenty minute beginner pilates with no equipment"],
		["Hey Magic, search for Pilates & mobility #2", "SEARCH_OPEN_YOUTUBE", "Pilates & mobility #2"],
		["Hey Magic, show YouTube results for beginner Pilates", "SHOW_YOUTUBE_RESULTS", "beginner Pilates"],
		["play my morning Pilates", "PLAY_SAVED_WORKOUT", "morning Pilates"],
		["play the first one", "PLAY_YOUTUBE_RESULT", 1],
		["play number two", "PLAY_YOUTUBE_RESULT", 2]
	])("preserves the argument in %j", (phrase, action, value) => {
		expect(matchCommand(phrase)).toEqual({ action, value });
	});

	it("uses free dictation after wake and retains the constrained path for bare legacy commands", () => {
		const dictation = "search you tube for twenty minute beginner pilates with no equipment";
		expect(interpretUtterance({ text: "hey magic search you tube for [unk]", dictation })).toEqual({
			command: { action: "SEARCH_YOUTUBE", value: "twenty minute beginner pilates with no equipment" },
			request: dictation
		});
		expect(interpretUtterance({ text: "[unk]", dictation: "play my morning pilates" }).command)
			.toEqual({ action: "PLAY_SAVED_WORKOUT", value: "morning pilates" });
		expect(interpretUtterance({ text: "hey magic pause my workout", dictation: "pause my work out" }).command).toBe("PAUSE_WORKOUT");
		expect(interpretUtterance({ text: "open calendar" }).command).toBe("OPEN_CALENDAR");
		expect(interpretUtterance({ text: "pause my workout" }).command).toBeNull();
		expect(interpretUtterance({ text: "hey magic", dictation: "" }).command).toBeNull();
	});

	it.each([
		["hey magic search you tube for [unk]", "search you to for twenty minute beginner pilates", "SEARCH_YOUTUBE"],
		["hey magic search for [unk]", "search four twenty minute beginner pilates", "SEARCH_OPEN_YOUTUBE"]
	])("recovers the full title when dictation mishears %j", (text, dictation, action) => {
		const result = text.split(" ").map((word, index) => ({ word, end: index + 1, conf: 1 }));
		const dictationWords = dictation.split(" ").map((word, index) => ({ word, start: index + 2, end: index + 3 }));
		expect(interpretUtterance({ text, result, dictation, dictationWords }).command)
			.toEqual({ action, value: "twenty minute beginner pilates" });
	});

	it.each([
		["restart", "RESTART_MIRROR"],
		["restart the mirror", "RESTART_MIRROR"],
		["reboot", "REBOOT_PI"],
		["reboot the pie", "REBOOT_PI"]
	])("matches the wake-addressed system request %j", (dictation, command) => {
		expect(interpretUtterance({ dictation }).command).toBe(command);
		expect(interpretUtterance({ text: dictation }).command).toBeNull();
	});

	it("requires the actual wake-addressed dictation to match a system command", () => {
		expect(interpretUtterance({ text: "hey magic reboot", dictation: "do not reboot" }).command).toBeNull();
		expect(interpretUtterance({ text: "hey magic restart", dictation: "restart the video" }).command).toBeNull();
	});

	it("uses a separate search follow-up as the query", () => {
		const dictation = "beginner Pilates without equipment";
		expect(interpretUtterance({ dictation, searchContinuation: true }).command)
			.toEqual({ action: "SEARCH_OPEN_YOUTUBE", value: dictation });
		expect(interpretUtterance({ text: dictation }).command).toBeNull();
	});

	it("arms Phone a Friend as a local wake-addressed command", () => {
		expect(interpretUtterance({ dictation: "Phone a friend" }).command).toBe("PHONE_A_FRIEND");
		expect(interpretUtterance({ text: "phone a friend" }).command).toBeNull();
		const text = "hey magic phone a friend";
		const result = [{ word: "phone", conf: 0.98 }];
		expect(interpretUtterance({ text, result, dictation: "phone friend" }).command).toBe("PHONE_A_FRIEND");
		expect(interpretUtterance({ text, result, dictation: "do not phone a friend" }).command).toBeNull();
	});
});
