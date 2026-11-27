import { describe, expect, it } from "vitest";
import VoiceCommands from "../../../../modules/voice-commands/command-matcher";

const { commandGrammar, matchCommand } = VoiceCommands;

describe("mirror voice commands", () => {
	it.each([
		["Open calendar", "OPEN_CALENDAR"],
		["Hey mirror, please show me my calendar!", "OPEN_CALENDAR"],
		["hide the calendar please", "CLOSE_CALENDAR"],
		["Start my workout", "START_WORKOUT"],
		["play the work out", "START_WORKOUT"],
		["stop workout", "STOP_WORKOUT"],
		["open calender", "OPEN_CALENDAR"],
		["close colander", "CLOSE_CALENDAR"],
		["start me workot", "START_WORKOUT"],
		["start my workouts", "START_WORKOUT"],
		["close wokrout", "STOP_WORKOUT"]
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
		const phrases = ["open calendar", "close calendar", "start my workout", "close the workout", "[unk]"];
		expect(commandGrammar).toEqual(expect.arrayContaining(phrases));
	});
});
