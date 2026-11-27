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
		console.error("Enable the Google Calendar API in the service account’s project and share the selected calendar with its email using Make changes to events.");
	}
	process.exitCode = 1;
});
