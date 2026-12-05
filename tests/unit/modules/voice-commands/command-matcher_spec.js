import { describe, expect, it } from "vitest";
import VoiceCommands from "../../../../modules/voice-commands/command-matcher";

const { commandGrammar, interpretUtterance, matchCommand } = VoiceCommands;

describe("mirror voice commands", () => {
	it.each([
		["Open calendar", "OPEN_CALENDAR"],
		["Hey mirror, please show me my calendar!", "OPEN_CALENDAR"],
		["Hey Magic, show me the calendar in week view", "CALENDAR_WEEK_VIEW"],
		["Hey Magic, switch to day view", "CALENDAR_DAY_VIEW"],
		["show me next week", "CALENDAR_NEXT_WEEK_VIEW"],
		["show me my calendar for next week", "CALENDAR_NEXT_WEEK_VIEW"],
		["Hey Magic, close my calendar", "CLOSE_CALENDAR"],
		["hide the calendar please", "CLOSE_CALENDAR"],
		["Start my workout", "START_WORKOUT"],
		["Hey Magic, start workout timer", "START_WORKOUT_TIMER"],
		["Hey Magic, stop the workout timer", "STOP_WORKOUT_TIMER"],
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
		["Hey Magic, open you tube", "OPEN_YOUTUBE"],
		["Hey Magic, play on YouTube", "OPEN_YOUTUBE"],
		["Hey Magic, go to Google", "OPEN_GOOGLE"],
		["Hey Magic, launch ChatGPT", "OPEN_CHATGPT"],
		["Hey Magic, could you open Chat G P T?", "OPEN_CHATGPT"],
		["Hey Magic, open chat G.P.T.", "OPEN_CHATGPT"],
		["Hey Magic, press play", "PLAY_MEDIA"],
		["Hey Magic, back to the mirror", "CLOSE_BROWSER"],
		["Hey Magic, close all open windows", "CLOSE_ALL_WINDOWS"],
		["Hey Mirror, could you close all the windows?", "CLOSE_ALL_WINDOWS"],
		["Hey Magic, close everything", "CLOSE_ALL_WINDOWS"],
		["Hey Magic, louder", "WORKOUT_VOLUME_UP"],
		["Hey Magic, rewind thirty seconds", "REWIND_WORKOUT"]
	])("maps %j to %s", (phrase, command) => {
		expect(matchCommand(phrase)).toBe(command);
	});

	it.each([
		"",
		"workout",
		"don't start my workout",
		"Hey Magic, don't close all the windows",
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

	it.each([
		["giulia", "julia"],
		["dylan", "dillon"]
	])("switches to %s through dictation and the constrained decoder", (profile, homophone) => {
		const text = `hey magic switch to ${profile}`;
		const command = { action: "SWITCH_HOME_PROFILE", value: profile };
		expect(commandGrammar).toContain(text);
		expect(commandGrammar).toContain(`hey magic switch to ${homophone}`);
		expect(matchCommand(text)).toEqual(command);
		expect(interpretUtterance({ dictation: `switch to ${homophone}` }).command).toEqual(command);
		expect(interpretUtterance({ text, dictation: "switch to [unk]" }).command).toEqual(command);
	});

	it.each(["switch to home", "switch to home profile", "switch to the home profile"])("switches to Home with %j", (dictation) => {
		const text = `hey magic ${dictation}`;
		const command = { action: "SWITCH_HOME_PROFILE", value: "home" };
		expect(commandGrammar).toContain(text);
		expect(matchCommand(text)).toEqual(command);
		expect(interpretUtterance({ dictation }).command).toEqual(command);
	});

	it("recognizes Dylan’s profile in the speech grammar and dictation", () => {
		const text = "hey magic switch to dylan's profile";
		const command = { action: "SWITCH_HOME_PROFILE", value: "dylan" };
		expect(commandGrammar).toContain(text);
		expect(matchCommand("Hey Magic, switch to Dylan’s profile")).toEqual(command);
		expect(interpretUtterance({ dictation: "switch to dylans profile" }).command).toEqual(command);
		expect(interpretUtterance({ dictation: "switch to dillon's profile" }).command).toEqual(command);
		expect(interpretUtterance({ text, dictation: "switch to [unk] profile" }).command).toEqual(command);
	});

	it.each([
		["start workout timer", "START_WORKOUT_TIMER"],
		["stop workout timer", "STOP_WORKOUT_TIMER"]
	])("recognizes %j through both voice decoders", (dictation, command) => {
		const text = `hey magic ${dictation}`;
		expect(commandGrammar).toContain(text);
		expect(interpretUtterance({ dictation }).command).toBe(command);
		expect(interpretUtterance({ text, dictation: "[unk]" }).command).toBe(command);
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
			"hey magic search google for [unk]",
			"hey magic type",
			"hey magic type [unk]",
			"hey magic open chat g p t",
			"hey magic close all open windows",
			"hey magic play [unk]",
			"hey magic day view",
			"hey magic show the week of [unk]",
			"hey magic phone a friend",
			"hey magic pause my workout",
			"hey magic start video",
			"hey magic volume down",
			"hey mirror keep playing"
		];
		expect(commandGrammar).toEqual(expect.arrayContaining(phrases));
	});

	it.each([
		["Hey Magic, show my calendar for December 3rd", "CALENDAR_DAY_VIEW", "December 3rd"],
		["day view 12/3", "CALENDAR_DAY_VIEW", "12/3"],
		["show me the week of December third", "CALENDAR_WEEK_VIEW", "December third"],
		["week view for next week", "CALENDAR_WEEK_VIEW", "next week"],
		["add a calendar event", "ADD_EVENT", ""],
		["create an event called Spin Class December 3rd", "ADD_EVENT", "called Spin Class December 3rd"],
		["Hey Magic, search YouTube for 20-minute beginner Pilates", "SEARCH_YOUTUBE", "20-minute beginner Pilates"],
		["search you tube for twenty minute beginner pilates with no equipment", "SEARCH_YOUTUBE", "twenty minute beginner pilates with no equipment"],
		["Hey Magic, search for Pilates & mobility #2", "SEARCH_CURRENT_SITE", "Pilates & mobility #2"],
		["Hey Magic, search Pilates & mobility #2", "SEARCH_CURRENT_SITE", "Pilates & mobility #2"],
		["Hey Magic, search on Google for Pi 5 Wi-Fi", "SEARCH_GOOGLE", "Pi 5 Wi-Fi"],
		["Hey Magic, open Google and search for tomato soup recipes", "SEARCH_GOOGLE", "tomato soup recipes"],
		["Hey Magic, open YouTube and search for beginner Pilates", "SEARCH_YOUTUBE", "beginner Pilates"],
		["Hey Magic, Google Raspberry Pi accessories", "SEARCH_GOOGLE", "Raspberry Pi accessories"],
		["Hey Magic, could you look up C++ references?", "SEARCH_GOOGLE", "C++ references?"],
		["Hey Magic, type Ask for C++ tips & café ideas!", "TYPE_TEXT", "Ask for C++ tips & café ideas!"],
		["Hey Magic, show YouTube results for beginner Pilates", "SHOW_YOUTUBE_RESULTS", "beginner Pilates"],
		["play my morning Pilates", "PLAY_SAVED_WORKOUT", "morning Pilates"],
		["Hey Magic, play Florence + the Machine on YouTube", "PLAY_YOUTUBE", "Florence + the Machine"],
		["Hey Magic, play on you tube 20-minute Pilates", "PLAY_YOUTUBE", "20-minute Pilates"],
		["Hey Magic, watch beginner Pilates", "PLAY_YOUTUBE", "beginner Pilates"],
		["Hey Magic, play 1 on YouTube", "PLAY_YOUTUBE_RESULT", 1],
		["play won on you tube", "PLAY_YOUTUBE_RESULT", 1],
		["select the video number two", "PLAY_YOUTUBE_RESULT", 2],
		["set the volume to fifty percent", "WORKOUT_VOLUME_SET", 50],
		["turn the volume up by fifteen percent", "WORKOUT_VOLUME_UP", 15],
		["search for cycling workouts on YouTube", "SEARCH_YOUTUBE", "cycling workouts"],
		["play the first one", "PLAY_YOUTUBE_RESULT", 1],
		["play number two", "PLAY_YOUTUBE_RESULT", 2],
		["play result two", "PLAY_YOUTUBE_RESULT", 2]
	])("preserves the argument in %j", (phrase, action, value) => {
		expect(matchCommand(phrase)).toEqual({ action, value });
	});

	it("leaves the range of visible result numbers to the browser", () => {
		expect(matchCommand("play result eight")).toEqual({ action: "PLAY_YOUTUBE_RESULT", value: 8 });
		expect(matchCommand("play number nine")).toEqual({ action: "PLAY_YOUTUBE_RESULT", value: 9 });
		expect(matchCommand("play number eleventy")).toBeNull();
	});

	it.each([
		["what can I say", "HELP"],
		["go down", "SCROLL_DOWN"],
		["scroll a little", "SCROLL_DOWN"],
		["scroll", "SCROLL_DOWN"],
		["scroll down a bit on YouTube", "SCROLL_DOWN"],
		["scroll up a little bit", "SCROLL_UP"],
		["make it louder on YouTube", "WORKOUT_VOLUME_UP"],
		["volume down a bit", "WORKOUT_VOLUME_DOWN"],
		["unmute the video", "WORKOUT_UNMUTE"],
		["turn up the speakers", "SPEAKER_VOLUME_UP"],
		["try that on YouTube", "SEARCH_LAST_YOUTUBE"],
		["skip ad", "SKIP_YOUTUBE_AD"],
		["could you skip the ad on YouTube", "SKIP_YOUTUBE_AD"],
		["skid add", "SKIP_YOUTUBE_AD"],
		["full screen", "YOUTUBE_FULLSCREEN"],
		["make it fullscreen on YouTube", "YOUTUBE_FULLSCREEN"],
		["exit full-screen", "YOUTUBE_EXIT_FULLSCREEN"],
		["back to the bottom panel", "YOUTUBE_EXIT_FULLSCREEN"],
		["scroll side bar", "YOUTUBE_SIDEBAR_DOWN"],
		["scroll up the sidebar on YouTube", "YOUTUBE_SIDEBAR_UP"],
		["scroll the recommendations down", "YOUTUBE_SIDEBAR_DOWN"],
		["could you go up please", "SCROLL_UP"],
		["what’s on tomorrow?", "CALENDAR_TOMORROW"],
		["how is the weather", "WEATHER_NOW"],
		["how about tomorrow", "ABOUT_TOMORROW"]
	])("matches the natural wording %j", (dictation, action) => {
		expect(interpretUtterance({ dictation }).command).toBe(action);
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
		expect(interpretUtterance({ text: "close all open windows" }).command).toBeNull();
		expect(interpretUtterance({ text: "hey magic", dictation: "" }).command).toBeNull();
	});

	it.each([
		["add", "spin class tomorrow from 6 to 7 PM", "ADD_EVENT"],
		["move", "tomorrow’s spin class to 8 PM", "MOVE_EVENT"],
		["reschedule", "tomorrow s pottery workshop to eight p m", "MOVE_EVENT"]
	])("passes the whole event request from free dictation after %s", (verb, value, action) => {
		const text = `hey magic ${verb} [unk]`;
		expect(commandGrammar).toContain(text);
		expect(interpretUtterance({ text, dictation: `${verb} ${value}` }).command).toEqual({ action, value });
		expect(interpretUtterance({ text: `${verb} ${value}` }).command).toBeNull();
	});

	it("uses the constrained move verb when the free decoder hears a different word", () => {
		const text = "hey magic move [unk]";
		const value = "tomorrow s pottery workshop to eight p m";
		const dictation = `moved ${value}`;
		const result = text.split(" ").map((word, index) => ({ word, end: index + 1, conf: 1 }));
		const dictationWords = dictation.split(" ").map((word, index) => ({ word, start: index + 2, end: index + 3 }));
		expect(interpretUtterance({ text, result, dictation, dictationWords }).command).toEqual({ action: "MOVE_EVENT", value });
	});

	it.each([
		["hey magic search you tube for [unk]", "search you to for twenty minute beginner pilates", "SEARCH_YOUTUBE"],
		["hey magic search for [unk]", "search four twenty minute beginner pilates", "SEARCH_CURRENT_SITE"]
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

	it("leaves negated requests alone even if the grammar heard a command", () => {
		const text = "hey magic play [unk]";
		const result = text.split(" ").map((word, index) => ({ word, end: index + 1, conf: 1 }));
		const dictation = "please do not play beginner pilates";
		const dictationWords = dictation.split(" ").map((word, index) => ({ word, start: index + 2, end: index + 3 }));
		expect(interpretUtterance({ text, result, dictation, dictationWords })).toEqual({ command: null });
	});

	it("lets the router prompt for bare searches and dictation", () => {
		expect(interpretUtterance({ dictation: "search for" }).command).toEqual({ action: "SEARCH_CURRENT_SITE", value: "" });
		expect(interpretUtterance({ dictation: "type" }).command).toEqual({ action: "TYPE_TEXT", value: "" });
		expect(interpretUtterance({ dictation: "don't type hello" }).command).toBeNull();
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
