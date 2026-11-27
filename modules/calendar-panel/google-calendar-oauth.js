const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync } = require("node:fs");
const { rename, rm, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { homedir } = require("node:os");
const { join } = require("node:path");

const directory = join(homedir(), ".config", "magicmirror", "google");
const authorizationUrl = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenUrl = "https://oauth2.googleapis.com/token";
const userInfoUrl = "https://openidconnect.googleapis.com/v1/userinfo";
const calendarUrl = "https://www.googleapis.com/calendar/v3/calendars";
const ownedScope = "https://www.googleapis.com/auth/calendar.events.owned";
const sharedScope = "https://www.googleapis.com/auth/calendar.events";
const sharedRoles = ["owner", "writer", "writerWithoutPrivateAccess"];
let cachedAccess;

function googleCalendarOAuthSelected () {
	return existsSync(join(directory, "credentials.json")) || existsSync(join(directory, "token.json"));
}

function googleCalendarOAuthConfigured () {
	return existsSync(join(directory, "credentials.json")) && existsSync(join(directory, "token.json"));
}

function isPrivate (stat) {
	return stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
}

function readPrivateJson (folder, filename) {
	let fd;
	try {
		fd = openSync(join(folder, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw new Error(`Could not open Google Calendar ${filename}. Check that it is a local file owned by your Pi account.`);
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || !isPrivate(stat)) throw new Error(`Set Google Calendar ${filename} permissions to 600.`);
		try {
			return JSON.parse(readFileSync(fd, "utf8"));
		} catch {
			throw new Error(`Could not read Google Calendar ${filename}.`);
		}
	} finally {
		closeSync(fd);
	}
}

function readClient (folder) {
	const json = readPrivateJson(folder, "credentials.json");
	if (!json) return null;
	const client = json.installed;
	if (typeof client?.project_id !== "string" || typeof client.client_id !== "string" || !client.client_id.endsWith(".apps.googleusercontent.com")
		|| typeof client.client_secret !== "string" || !client.client_secret) {
		throw new Error("Use the MagicMirror Desktop app OAuth client JSON for Google Calendar credentials.json.");
	}
	return client;
}

function reauthorizeError (message) {
	return Object.assign(new Error(`${message} Run node --run calendar:authorize on the Pi desktop.`), {
		code: "CALENDAR_OAUTH_REAUTHORIZE"
	});
}

function readAuthorization (folder) {
	const stored = readPrivateJson(folder, "token.json");
	if (stored && ![stored.authorizationId, stored.clientId, stored.calendarId, stored.accountEmail, stored.refreshToken].every((value) => typeof value === "string" && value)) {
		throw reauthorizeError("The saved Google Calendar authorization is incomplete.");
	}
	return stored;
}

function loadGoogleCalendarSelection (folder = directory) {
	const stored = readAuthorization(folder);
	if (!stored) return null;
	const { calendarId, accountEmail, authorizationId } = stored;
	return { calendarId, accountEmail, authorizationId };
}

async function requestGoogle (url, options = {}, signal) {
	const timeout = AbortSignal.timeout(10_000);
	let response;
	try {
		response = await fetch(url, { ...options, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new Error("Could not reach Google Calendar. Check the Pi’s network connection.");
	}
	const body = await response.json().catch(() => null);
	if (!response.ok) {
		if (url === tokenUrl && body?.error === "invalid_grant") {
			throw reauthorizeError("The Google Calendar authorization has expired or was revoked.");
		}
		throw Object.assign(new Error(`Google returned HTTP ${response.status} during calendar authorization.`), { status: response.status });
	}
	if (!body || typeof body !== "object") throw new Error("Google returned an unreadable response during calendar authorization.");
	return body;
}

function requestToken (client, parameters, signal) {
	return requestGoogle(tokenUrl, {
		method: "POST",
		body: new URLSearchParams({ ...parameters, client_id: client.client_id, client_secret: client.client_secret })
	}, signal);
}

async function getGoogleCalendarAccessToken (signal, selection, folder = directory) {
	signal?.throwIfAborted();
	const stored = readAuthorization(folder);
	const client = readClient(folder);
	if (!stored || !client || client.client_id !== stored.clientId) {
		throw reauthorizeError("Google Calendar needs authorization for the installed Desktop app client.");
	}
	if (selection && (stored.authorizationId !== selection.authorizationId || stored.calendarId !== selection.calendarId || stored.accountEmail !== selection.accountEmail)) {
		throw Object.assign(new Error("Google Calendar authorization changed. Try the command again."), { code: "CALENDAR_OAUTH_REAUTHORIZE" });
	}
	if (cachedAccess?.authorizationId === stored.authorizationId && cachedAccess.expiresAt > Date.now() + 30_000) return cachedAccess.token;
	const response = await requestToken(client, { grant_type: "refresh_token", refresh_token: stored.refreshToken }, signal);
	if (typeof response.access_token !== "string" || !response.access_token) throw reauthorizeError("Google did not renew the Calendar access token.");
	cachedAccess = { authorizationId: stored.authorizationId, token: response.access_token, expiresAt: Date.now() + (Number(response.expires_in) || 0) * 1000 };
	return cachedAccess.token;
}

function authorizationMessage ({ name, role }) {
	const access = role === "writerWithoutPrivateAccess" ? "write access to non-private events" : "write access";
	return `Google Calendar authorized ${access} for ${JSON.stringify(name)}.`;
}

async function finishAuthorizationInBrowser (client, accountEmail, eventScope, openBrowser, complete) {
	const state = randomBytes(32).toString("base64url");
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const host = `127.0.0.1:${server.address().port}`;
	const origin = `http://${host}`;
	const redirectUri = `${origin}/oauth2callback`;
	const auth = new URL(authorizationUrl);
	auth.search = new URLSearchParams({
		client_id: client.client_id, redirect_uri: redirectUri, response_type: "code",
		scope: `openid email ${eventScope}`, access_type: "offline", prompt: "consent select_account",
		login_hint: accountEmail, state, code_challenge: challenge, code_challenge_method: "S256"
	}).toString();
	let timer;
	let accepted = false;
	const received = new Promise((resolve, reject) => {
		timer = setTimeout(() => reject(new Error("Google Calendar sign-in timed out. Run the authorization command again.")), 300_000);
		server.on("request", (request, response) => {
			const url = URL.parse(request.url, origin);
			const code = url?.searchParams.get("code");
			const denied = url?.searchParams.has("error");
			response.setHeader("Content-Type", "text/plain; charset=utf-8");
			response.setHeader("Cache-Control", "no-store");
			response.setHeader("Referrer-Policy", "no-referrer");
			if (request.method !== "GET" || request.headers.host !== host || url?.origin !== origin
				|| url.pathname !== "/oauth2callback" || url.searchParams.get("state") !== state || !(code || denied)) {
				response.writeHead(400).end("This is not the pending MagicMirror authorization request.");
				return;
			}
			if (accepted) {
				response.writeHead(409).end("Authorization is already being handled in the original browser tab.");
				return;
			}
			accepted = true;
			resolve({ response, code, denied });
		});
	});
	try {
		const [, { response, code, denied }] = await Promise.all([openBrowser(auth.href), received]);
		try {
			if (denied) throw new Error("Google Calendar access was declined. Run authorization again to grant access.");
			const result = await complete({ code, verifier, redirectUri });
			response.end(`${authorizationMessage(result)} You can close this tab and run node --run calendar:check in your Pi terminal.`);
			return result;
		} catch (error) {
			response.writeHead(400).end(`Calendar authorization failed. ${error.message}`);
			throw error;
		}
	} finally {
		clearTimeout(timer);
		server.close();
	}
}

async function saveAuthorization (client, { code, verifier, redirectUri }, { accountEmail, calendarId, permission, eventScope, folder }) {
	const tokens = await requestToken(client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri });
	if (typeof tokens.refresh_token !== "string" || !tokens.refresh_token || typeof tokens.access_token !== "string" || !tokens.access_token) {
		throw new Error("Google did not provide both Calendar tokens. Run authorization again and allow offline access.");
	}
	if (!String(tokens.scope).split(/\s+/).includes(eventScope)) {
		throw new Error("Google Calendar event-editing permission was not granted. Select the Calendar permission on Google’s consent screen when you retry.");
	}
	const options = { headers: { Authorization: `Bearer ${tokens.access_token}` } };
	const identity = await requestGoogle(userInfoUrl, options);
	if (identity.email_verified !== true || typeof identity.email !== "string" || identity.email.toLowerCase() !== accountEmail.toLowerCase()) {
		throw new Error("Google signed in to a different account. Run authorization again and select the intended account.");
	}
	const calendar = await requestGoogle(`${calendarUrl}/${encodeURIComponent(calendarId)}/events?maxResults=1&fields=summary,timeZone,accessRole`, options).catch((error) => {
		if (error.status === 404) throw new Error("Google could not find that calendar for the signed-in account. Check the exact Calendar ID and the account’s access.");
		if (error.status === 403) throw new Error("Google refused access to the selected calendar. Check the account’s calendar access and the Calendar API in the MagicMirror project.");
		throw error;
	});
	if (!(permission === "owned" ? calendar.accessRole === "owner" : sharedRoles.includes(calendar.accessRole))) {
		throw new Error("The signed-in Google account does not have the chosen permission on that calendar.");
	}
	if (typeof calendar.summary !== "string" || !calendar.summary) throw new Error("Google did not return the selected calendar’s name.");
	const authorization = {
		authorizationId: randomUUID(), clientId: client.client_id, calendarId, accountEmail: identity.email, refreshToken: tokens.refresh_token
	};
	const tokenPath = join(folder, "token.json");
	const pending = `${tokenPath}.${randomUUID()}`;
	try {
		await writeFile(pending, `${JSON.stringify(authorization)}\n`, { mode: 0o600, flag: "wx" });
		await rename(pending, tokenPath);
	} finally {
		await rm(pending, { force: true });
	}
	return { name: calendar.summary, role: calendar.accessRole };
}

async function authorizeGoogleCalendar ({ projectId, accountEmail, calendarId, permission, openBrowser, folder = directory }) {
	if (!/^[^@\s]+@[^@\s]+$/.test(accountEmail) || !calendarId || !["owned", "shared"].includes(permission)) {
		throw new Error("Choose the Google sign-in email, exact Calendar ID, and owned or shared permission.");
	}
	const client = readClient(folder);
	if (!client) throw new Error("Place the MagicMirror Desktop app OAuth client JSON at ~/.config/magicmirror/google/credentials.json.");
	const stat = lstatSync(folder);
	if (!stat.isDirectory() || !isPrivate(stat)) throw new Error("Set permissions on ~/.config/magicmirror/google to 700.");
	if (client.project_id !== projectId) throw new Error("The Desktop app client JSON does not match the supplied MagicMirror Google Cloud project ID.");
	const eventScope = permission === "owned" ? ownedScope : sharedScope;
	return finishAuthorizationInBrowser(client, accountEmail, eventScope, openBrowser,
		(exchange) => saveAuthorization(client, exchange, { accountEmail, calendarId, permission, eventScope, folder }));
}

module.exports = { authorizationMessage, authorizeGoogleCalendar, getGoogleCalendarAccessToken, googleCalendarOAuthConfigured, googleCalendarOAuthSelected, loadGoogleCalendarSelection };
