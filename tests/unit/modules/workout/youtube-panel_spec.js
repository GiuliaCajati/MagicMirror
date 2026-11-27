import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import PanelModule from "../../../../modules/workout/youtube-panel";

const { YouTubePanel } = PanelModule;
const mirrorUrl = "http://localhost:8080/";
const homePage = "https://www.youtube.com/";
const watchPage = "https://www.youtube.com/watch?v=pNqrkGnkUWc";
const bounds = { x: 12, y: 350, width: 776, height: 238 };

/**
 * Wire the panel to an in-memory Electron window and guest view.
 * @returns {object} The panel, its host, and the Electron mocks.
 */
function makePanel () {
	const session = Object.assign(new EventEmitter(), {
		setPermissionCheckHandler: vi.fn(),
		setPermissionRequestHandler: vi.fn()
	});
	const WebContentsView = vi.fn(function () {
		let url = "about:blank";
		this.setBounds = vi.fn();
		this.setBackgroundColor = vi.fn();
		this.webContents = Object.assign(new EventEmitter(), {
			session,
			getURL: vi.fn(() => url),
			isLoadingMainFrame: vi.fn().mockReturnValue(false),
			loadURL: vi.fn((newUrl) => {
				url = newUrl;
				return Promise.resolve();
			}),
			setWindowOpenHandler: vi.fn(),
			executeJavaScript: vi.fn().mockResolvedValue(undefined),
			executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue(true),
			focus: vi.fn(),
			insertText: vi.fn().mockResolvedValue(undefined),
			isDestroyed: vi.fn().mockReturnValue(false),
			close: vi.fn()
		});
	});
	const electron = { WebContentsView, session: { fromPartition: vi.fn().mockReturnValue(session) } };
	const window = Object.assign(new EventEmitter(), {
		contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
		isDestroyed: vi.fn().mockReturnValue(false),
		getContentBounds: vi.fn().mockReturnValue({ width: 800, height: 600 }),
		webContents: Object.assign(new EventEmitter(), {
			mainFrame: { url: mirrorUrl },
			ipc: new EventEmitter(),
			getZoomFactor: vi.fn().mockReturnValue(1),
			send: vi.fn()
		})
	});
	const panel = new YouTubePanel();
	panel.attach(window, electron, mirrorUrl, vi.fn());
	return { panel, window, WebContentsView, session, fromPartition: electron.session.fromPartition };
}

describe("public YouTube workout panel", () => {
	it("opens YouTube for a cold play and reuses the view for repeat play", () => {
		const { panel, window, WebContentsView } = makePanel();
		panel.open({ action: "play" }, bounds);
		const [view] = WebContentsView.mock.instances;
		expect(window.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view);
		expect(view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith(homePage);

		const video = { paused: true, play: vi.fn().mockResolvedValue(undefined) };
		view.webContents.getURL.mockReturnValue(watchPage);
		view.webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(runInNewContext(script, {
			URL, location: new URL(watchPage), document: { querySelector: () => video }
		})));
		panel.open({ action: "play" }, bounds);
		expect(WebContentsView).toHaveBeenCalledTimes(1);
		expect(view.webContents.loadURL).toHaveBeenCalledTimes(1);
		expect(view.webContents.executeJavaScript).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
		expect(video.play).toHaveBeenCalledExactlyOnceWith();
	});

	it("pauses the guest video without toggling it and resumes only on play", () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		const video = {
			paused: false,
			play () { this.paused = false; return Promise.resolve(); },
			pause () { this.paused = true; }
		};
		view.webContents.getURL.mockReturnValue(watchPage);
		view.webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(runInNewContext(script, {
			URL, location: new URL(watchPage), document: { querySelector: () => video }
		})));
		panel.control("pause");
		panel.control("pause");
		panel.control("toggle");
		expect(video.paused).toBe(true);
		expect(view.webContents.executeJavaScript).toHaveBeenCalledTimes(2);
		panel.control("play");
		expect(video.paused).toBe(false);
	});

	it("uses the complete dictated phrase only as the encoded YouTube search query", () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "search", query: "  Pilates & mobility #2 / https://example.test  " }, bounds);
		const [view] = WebContentsView.mock.instances;
		expect(view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith("https://www.youtube.com/results?search_query=Pilates+%26+mobility+%232+%2F+https%3A%2F%2Fexample.test");
	});

	it("inserts dictation in the open YouTube view after confirming an editable field", async () => {
		const { panel, WebContentsView } = makePanel();
		const text = "C++ & Pilates — café!";
		expect(await panel.typeText(text)).toBe(false);
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		expect(await panel.typeText(text)).toBe(true);
		expect(webContents.focus).toHaveBeenCalledOnce();
		expect(webContents.insertText).toHaveBeenCalledExactlyOnceWith(text);
		expect(webContents.executeJavaScriptInIsolatedWorld.mock.calls[0][1][0].code).not.toContain(text);
		webContents.executeJavaScriptInIsolatedWorld.mockResolvedValue(false);
		expect(await panel.typeText("nothing to type here")).toBe(false);
		expect(webContents.insertText).toHaveBeenCalledOnce();
	});

	it("honors a return to the current URL while another page is loading", () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		panel.open({ action: "home" }, bounds);
		expect(view.webContents.loadURL).toHaveBeenCalledTimes(1);

		view.webContents.isLoadingMainFrame.mockReturnValue(true);
		panel.open({ action: "home" }, bounds);
		expect(view.webContents.loadURL).toHaveBeenNthCalledWith(2, homePage);
	});

	it("clamps the mounted pane to the zoomed host and resizes the same view", () => {
		const { panel, window, WebContentsView } = makePanel();
		window.webContents.getZoomFactor.mockReturnValue(1.25);
		panel.open({ action: "home" }, { x: -40, y: 200, width: 900, height: 400 });
		const [view] = WebContentsView.mock.instances;
		expect(view.setBounds).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 250, width: 800, height: 350 });

		window.getContentBounds.mockReturnValue({ width: 1024, height: 720 });
		window.webContents.getZoomFactor.mockReturnValue(0.8);
		panel.resize({ x: 20, y: 350, width: 1200, height: 900 });
		panel.resize({ ...bounds, width: Infinity });
		expect(view.setBounds).toHaveBeenCalledTimes(2);
		expect(view.setBounds).toHaveBeenLastCalledWith({ x: 16, y: 280, width: 960, height: 440 });
		expect(WebContentsView).toHaveBeenCalledTimes(1);
	});

	it("isolates public playback and blocks guest popups, downloads, and permissions", () => {
		const { panel, WebContentsView, session, fromPartition } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		expect(fromPartition).toHaveBeenCalledExactlyOnceWith("magicmirror-public-youtube");
		expect(WebContentsView).toHaveBeenCalledExactlyOnceWith({
			webPreferences: {
				session,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				autoplayPolicy: "no-user-gesture-required",
				disableDialogs: true,
				disableHtmlFullscreenWindowResize: true
			}
		});
		expect(view.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: "deny" });
		expect(session.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false);
		const permission = vi.fn();
		session.setPermissionRequestHandler.mock.calls[0][0](view.webContents, "media", permission);
		expect(permission).toHaveBeenCalledExactlyOnceWith(false);
		const preventDefault = vi.fn();
		session.emit("will-download", { preventDefault });
		expect(preventDefault).toHaveBeenCalledExactlyOnceWith();
	});

	it.each(["will-navigate", "will-redirect"])("restricts guest top-level %s to YouTube and its consent origins", (type) => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		const preventDefault = vi.fn();
		for (const url of [watchPage, "https://consent.youtube.com/", "https://consent.google.com/"]) {
			view.webContents.emit(type, { url, isMainFrame: true, preventDefault });
		}
		expect(preventDefault).not.toHaveBeenCalled();
		for (const url of ["https://www.youtube.com.example.test/", "http://www.youtube.com/", "file:///tmp/test", "https://accounts.google.com/"]) {
			view.webContents.emit(type, { url, isMainFrame: true, preventDefault });
		}
		expect(preventDefault).toHaveBeenCalledTimes(4);
	});

	it("accepts IPC only from the mirror's main frame and closes the view once", () => {
		const { panel, window, WebContentsView } = makePanel();
		const { ipc, mainFrame } = window.webContents;
		const request = { action: "home" };
		ipc.emit("workout-youtube:open", { senderFrame: { url: mirrorUrl } }, request, bounds);
		mainFrame.url = "https://example.test/";
		ipc.emit("workout-youtube:open", { senderFrame: mainFrame }, request, bounds);
		expect(WebContentsView).not.toHaveBeenCalled();

		mainFrame.url = mirrorUrl;
		ipc.emit("workout-youtube:open", { senderFrame: mainFrame }, request, bounds);
		const [view] = WebContentsView.mock.instances;
		expect(panel.opened).toBe(true);
		ipc.emit("workout-youtube:close", { senderFrame: { url: mirrorUrl } });
		expect(view.webContents.close).not.toHaveBeenCalled();
		ipc.emit("workout-youtube:close", { senderFrame: mainFrame });
		ipc.emit("workout-youtube:close", { senderFrame: mainFrame });
		expect(panel.opened).toBe(false);
		expect(window.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(view);
		expect(view.webContents.close).toHaveBeenCalledExactlyOnceWith();
	});

	it("dismisses the panel and notifies the mirror when the focused guest receives Escape", () => {
		const { panel, window, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		const preventDefault = vi.fn();
		view.webContents.emit("before-input-event", { preventDefault }, { type: "keyDown", key: "Escape" });
		expect(preventDefault).toHaveBeenCalledExactlyOnceWith();
		expect(view.webContents.close).toHaveBeenCalledExactlyOnceWith();
		expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith("workout-youtube:closed");
	});
});
