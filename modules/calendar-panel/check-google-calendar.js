require("../../js/alias-resolver");

const { loadConfig } = require("../../js/utils");
const { checkGoogleCalendar } = require("./calendar-voice");

async function main () {
	const { name, role } = await checkGoogleCalendar(loadConfig().fullConf);
	const access = role === "writerWithoutPrivateAccess" ? "write access to non-private events" : "write access";
	console.log(`Google Calendar verified ${access} for ${JSON.stringify(name)}.`);
}

main().catch((error) => {
	console.error(`Calendar check failed. ${error.message}`.trim());
	if ([403, 404].includes(error.status)) {
		console.error("Check the selected calendar’s ID and write access and verify that the Google Calendar API is enabled in the OAuth client’s project.");
	}
	process.exitCode = 1;
});
