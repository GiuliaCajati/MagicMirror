const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline/promises");
const { parseArgs } = require("node:util");
const { browserEnvironment } = require("../workout/browser-environment.js");
const { authorizeGoogleCalendar } = require("./google-calendar-oauth.js");

async function openChromium (url, env) {
	const args = ["--new-window", "--incognito", "--no-first-run"];
	if (env.WAYLAND_DISPLAY) args.push("--ozone-platform=wayland");
	args.push(url);
	for (const executable of ["chromium", "chromium-browser"]) {
		const browser = spawn(executable, args, { env, detached: true, stdio: "ignore" });
		try {
			await once(browser, "spawn");
			browser.unref();
			console.log("Look for Google sign-in on the Pi screen. Keep this terminal open.");
			return;
		} catch (error) {
			if (error.code !== "ENOENT") throw new Error("Could not open Chromium on the Pi desktop.");
		}
	}
	throw new Error("Install Chromium on the Pi and run the authorization command again.");
}

async function main () {
	const { values } = parseArgs({ options: {
		help: { type: "boolean" },
		"project-id": { type: "string" },
		account: { type: "string" },
		"calendar-id": { type: "string" },
		permission: { type: "string" }
	} });
	if (values.help) {
		console.log("Run node --run calendar:authorize on the Pi while its desktop is running. Chromium opens on the Pi screen.");
		console.log("Optional arguments after -- are --project-id, --account, --calendar-id, and --permission owned|shared.");
		return;
	}
	const env = browserEnvironment(process.env);
	if (!env.WAYLAND_DISPLAY && !env.DISPLAY) {
		throw new Error("No running Pi desktop was found. Log in on the Pi screen, then run this command again.");
	}
	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	let projectId;
	let accountEmail;
	let calendarId;
	let permission;
	try {
		projectId = (values["project-id"] ?? await terminal.question("MagicMirror project ID from the Google Cloud console: ")).trim();
		accountEmail = (values.account ?? await terminal.question("Google email address you will sign in with: ")).trim();
		calendarId = (values["calendar-id"] ?? await terminal.question("Exact target Calendar ID (enter primary only for this account’s primary calendar): ")).trim();
		permission = (values.permission ?? await terminal.question("Type owned if that account owns the calendar, or shared if it has permission to edit it: ")).trim().toLowerCase();
	} finally {
		terminal.close();
	}
	if (!projectId) throw new Error("Enter the project ID shown for MagicMirror in Google Cloud.");
	const { name, role } = await authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission, openBrowser: (url) => openChromium(url, env) });
	const access = role === "writerWithoutPrivateAccess" ? "write access to non-private events" : "write access";
	console.log(`Google Calendar authorized ${access} for ${JSON.stringify(name)}. Restart MagicMirror using your usual launcher.`);
}

main().catch((error) => {
	console.error(error.code?.startsWith("ERR_PARSE_ARGS") ? "For usage run node --run calendar:authorize -- --help." : error.message);
	if ([403, 404].includes(error.status)) console.error("Check the Calendar ID, sharing permission, and Calendar API in the MagicMirror project.");
	process.exitCode = 1;
});
