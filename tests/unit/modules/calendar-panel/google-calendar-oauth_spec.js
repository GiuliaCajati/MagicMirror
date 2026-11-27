import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const http = require("node:http");

const modulePath = require.resolve("../../../../modules/calendar-panel/google-calendar-oauth.js");
const accountEmail = "owner@example.test";
const projectId = "magicmirror-example";
const clientId = "example-client.apps.googleusercontent.com";
const calendarId = "family@group.calendar.google.com";
const ownedScope = "https://www.googleapis.com/auth/calendar.events.owned";
const sharedScope = "https://www.googleapis.com/auth/calendar.events";
const googleToken = "https://oauth2.googleapis.com/token";
const userInfo = "https://openidconnect.googleapis.com/v1/userinfo";
const googleEvents = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?maxResults=1&fields=summary,timeZone,accessRole`;
let folder;
let OAuth;
let server;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "magicmirror-oauth-test-"));
	await writeFile(join(folder, "credentials.json"), JSON.stringify({
		installed: { project_id: projectId, client_id: clientId, client_secret: "fake-client-secret" }
	}), { mode: 0o600 });
	server = Object.assign(new EventEmitter(), {
		listen: vi.fn(() => queueMicrotask(() => server.emit("listening"))),
		address: () => ({ port: 32100 }),
		close: vi.fn()
	});
	vi.spyOn(http, "createServer").mockReturnValue(server);
	delete require.cache[modulePath];
	OAuth = require(modulePath);
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await rm(folder, { recursive: true, force: true });
});

/**
 * Simulate a local Chromium redirect and stub the Google endpoints for the selected account.
 * @param {object} settings Scenario overrides.
 * @param {string} settings.email Email returned by Google.
 * @param {string} settings.role Calendar role returned by Google.
 * @param {string} settings.scope Requested Calendar scope.
 * @param {string} settings.grantedScope Scope Google actually grants.
 * @param {boolean} settings.denied Whether the user declines access.
 * @returns {object} Browser and Google request mocks.
 */
function google ({ email = accountEmail, role = "owner", scope = ownedScope, grantedScope = scope, denied = false } = {}) {
	let browserUrl;
	const callback = { setHeader: vi.fn(), end: vi.fn(), writeHead: vi.fn().mockReturnThis() };
	const openBrowser = vi.fn((url) => {
		browserUrl = new URL(url);
		expect(browserUrl.origin).toBe("https://accounts.google.com");
		const params = browserUrl.searchParams;
		expect(params.get("scope")).toBe(`openid email ${scope}`);
		expect(params.get("access_type")).toBe("offline");
		expect(params.get("login_hint")).toBe(accountEmail);
		expect(params.get("code_challenge_method")).toBe("S256");
		expect(params.get("redirect_uri")).toBe("http://127.0.0.1:32100/oauth2callback");
		const request = { method: "GET", headers: { host: "127.0.0.1:32100" } };
		const forged = { setHeader: vi.fn(), end: vi.fn(), writeHead: vi.fn().mockReturnThis() };
		server.emit("request", { ...request, url: "/oauth2callback?state=wrong&code=forged" }, forged);
		expect(forged.writeHead).toHaveBeenCalledWith(400);
		const result = denied ? "error=access_denied" : "code=fixture-code";
		server.emit("request", { ...request, url: `/oauth2callback?state=${params.get("state")}&${result}` }, callback);
	});
	const fetch = vi.fn((url, options) => {
		if (url === googleToken && options.body.get("grant_type") === "refresh_token") {
			expect(options.body.get("refresh_token")).toBe("fixture-refresh");
			return Response.json({ access_token: "refreshed-access", expires_in: 3600 });
		}
		if (url === googleToken) {
			expect(options.body.get("grant_type")).toBe("authorization_code");
			expect(options.body.get("code")).toBe("fixture-code");
			expect(options.body.get("client_id")).toBe(clientId);
			const challenge = createHash("sha256").update(options.body.get("code_verifier")).digest("base64url");
			expect(challenge).toBe(browserUrl.searchParams.get("code_challenge"));
			return Response.json({ scope: grantedScope, access_token: "fixture-access", refresh_token: "fixture-refresh" });
		}
		expect(options.headers.Authorization).toBe("Bearer fixture-access");
		expect(options.method).toBeUndefined();
		if (url === userInfo) return Response.json({ email, email_verified: true });
		expect(url).toBe(googleEvents);
		return Response.json({ summary: "Family", timeZone: "America/New_York", accessRole: role });
	});
	vi.stubGlobal("fetch", fetch);
	return { openBrowser, fetch, callback };
}

describe("Google Calendar Desktop app authorization", () => {
	it("validates the PKCE redirect and selected owner calendar, then refreshes from the private saved token", async () => {
		const { openBrowser, fetch, callback } = google();
		const reachedCalendar = Promise.withResolvers();
		const releaseCalendar = Promise.withResolvers();
		const originalFetch = fetch.getMockImplementation();
		fetch.mockImplementation((url, options) => {
			if (url !== googleEvents) return originalFetch(url, options);
			reachedCalendar.resolve();
			return releaseCalendar.promise.then(() => originalFetch(url, options));
		});
		const selectionAtCallback = vi.fn();
		callback.end.mockImplementation(() => selectionAtCallback(OAuth.loadGoogleCalendarSelection(folder)));
		const authorization = OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder });
		await reachedCalendar.promise;
		try {
			expect(callback.end).not.toHaveBeenCalled();
			expect(OAuth.loadGoogleCalendarSelection(folder)).toBeNull();
		} finally {
			releaseCalendar.resolve();
		}
		await expect(authorization).resolves.toEqual({ name: "Family", role: "owner" });
		expect(server.listen).toHaveBeenCalledWith(0, "127.0.0.1");
		expect(server.close).toHaveBeenCalledOnce();
		expect(callback.setHeader).toHaveBeenCalledWith("Content-Type", "text/plain; charset=utf-8");
		expect(callback.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
		expect(callback.end).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Google Calendar authorized write access for"));
		expect(callback.end.mock.calls[0][0]).not.toMatch(/fixture-(?:code|access|refresh)/);
		expect(selectionAtCallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accountEmail, calendarId }));
		const tokenFile = join(folder, "token.json");
		expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
		const saved = await readFile(tokenFile, "utf8");
		expect(saved).toContain("fixture-refresh");
		expect(saved).not.toContain("fixture-access");
		expect(saved).not.toContain("fake-client-secret");
		const selected = OAuth.loadGoogleCalendarSelection(folder);
		expect(selected).toEqual({ accountEmail, calendarId, authorizationId: expect.any(String) });
		expect(await OAuth.getGoogleCalendarAccessToken(undefined, selected, folder)).toBe("refreshed-access");
		expect(await OAuth.getGoogleCalendarAccessToken(undefined, selected, folder)).toBe("refreshed-access");
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([googleToken, userInfo, googleEvents, googleToken]);
	});

	it("requires an explicit shared permission to select a calendar where the user is a writer", async () => {
		const { openBrowser } = google({ role: "writer", scope: sharedScope });
		await expect(OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "shared", openBrowser, folder })).resolves.toEqual({ name: "Family", role: "writer" });
	});

	it("rejects a different signed-in account before reading the calendar or saving a token", async () => {
		const { openBrowser, fetch, callback } = google({ email: "wrong@example.test" });
		await expect(OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder })).rejects.toThrow(/different account/);
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([googleToken, userInfo]);
		expect(OAuth.loadGoogleCalendarSelection(folder)).toBeNull();
		expect(callback.end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Calendar authorization failed\. .*different account/));
	});

	it("rejects read-only access without saving an authorization and rejects a different project before opening Chromium", async () => {
		const { openBrowser, callback } = google({ role: "reader" });
		await expect(OAuth.authorizeGoogleCalendar({ projectId: "another-project", accountEmail, calendarId, permission: "owned", openBrowser, folder })).rejects.toThrow(/project ID/);
		expect(openBrowser).not.toHaveBeenCalled();
		await expect(OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder })).rejects.toThrow(/does not have the chosen permission/);
		expect(OAuth.loadGoogleCalendarSelection(folder)).toBeNull();
		expect(callback.end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Calendar authorization failed\. .*does not have the chosen permission/));
	});

	it("shows a declined consent in Chromium without exchanging a code", async () => {
		const { openBrowser, fetch, callback } = google({ denied: true });
		await expect(OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder })).rejects.toThrow(/access was declined/);
		expect(fetch).not.toHaveBeenCalled();
		expect(callback.end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Calendar authorization failed\. .*access was declined/));
		expect(OAuth.loadGoogleCalendarSelection(folder)).toBeNull();
	});

	it("shows missing Calendar permission in Chromium when consent omits that scope", async () => {
		const { openBrowser, fetch, callback } = google({ grantedScope: "openid https://www.googleapis.com/auth/userinfo.email" });
		await expect(OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder })).rejects.toThrow(/event-editing permission was not granted/);
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([googleToken]);
		expect(callback.end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Calendar authorization failed\. .*event-editing permission was not granted/));
		expect(OAuth.loadGoogleCalendarSelection(folder)).toBeNull();
	});

	it("gives a reauthorization error when Google has revoked the saved token", async () => {
		const { openBrowser, fetch } = google();
		await OAuth.authorizeGoogleCalendar({ projectId, accountEmail, calendarId, permission: "owned", openBrowser, folder });
		fetch.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
		const selection = OAuth.loadGoogleCalendarSelection(folder);
		await expect(OAuth.getGoogleCalendarAccessToken(undefined, selection, folder)).rejects.toMatchObject({ code: "CALENDAR_OAUTH_REAUTHORIZE" });
	});
});
