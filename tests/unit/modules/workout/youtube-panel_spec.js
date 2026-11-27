import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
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
	it("counts a playing watch video, including ads, but excludes a homepage preview", async () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		const { window } = new JSDOM(`
			<div id="movie_player" class="ad-showing"><video class="html5-main-video" muted></video></div>
		`, {
			url: homePage,
			runScripts: "outside-only"
		});
		try {
			const video = window.document.querySelector("video");
			Object.defineProperties(video, {
				paused: { value: false, writable: true },
				ended: { value: false, writable: true },
				readyState: { value: 3 }
			});
			webContents.getURL.mockImplementation(() => window.location.href);
			webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(window.eval(script)));
			expect(await panel.isPlaying()).toBe(false);
			window.history.pushState(null, "", watchPage);
			expect(await panel.isPlaying()).toBe(true);
			video.paused = true;
			expect(await panel.isPlaying()).toBe(false);
			video.paused = false;
			video.ended = true;
			expect(await panel.isPlaying()).toBe(false);
			panel.close();
			expect(await panel.isPlaying()).toBe(false);
		} finally {
			window.close();
		}
	});

	it("reports interaction inside the guest without treating repeated keys or pointer jitter as activity", () => {
		const { panel, WebContentsView } = makePanel();
		panel.onDisplayActivity = vi.fn();
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		webContents.emit("before-input-event", {}, { type: "keyDown", isAutoRepeat: true });
		webContents.emit("before-mouse-event", {}, { type: "mouseMove", movementX: 1, movementY: 1 });
		expect(panel.onDisplayActivity).not.toHaveBeenCalled();
		webContents.emit("input-event", {}, { type: "touchStart" });
		webContents.emit("input-event", {}, { type: "mouseDown" });
		expect(panel.onDisplayActivity).toHaveBeenCalledOnce();
	});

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

	it("raises and unmutes YouTube's player even when the underlying video element is at full volume", async () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		let volume = 40;
		let muted = true;
		const player = {
			getVolume: () => volume,
			setVolume: vi.fn((value) => { volume = value; }),
			isMuted: () => muted,
			mute: vi.fn(() => { muted = true; }),
			unMute: vi.fn(() => { muted = false; })
		};
		const video = { volume: 1, muted: false, closest: () => player };
		webContents.getURL.mockReturnValue(watchPage);
		webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(runInNewContext(script, {
			URL, location: new URL(watchPage), document: { querySelector: () => video }
		})));

		expect(await panel.controlYouTube("volume-up", null, undefined, 20)).toEqual({ volume: 60, muted: false, changed: true });
		expect(player.setVolume).toHaveBeenCalledExactlyOnceWith(60);
		expect(player.unMute).toHaveBeenCalledOnce();
		expect(await panel.controlYouTube("mute")).toEqual({ volume: 60, muted: true, changed: true });
		expect(await panel.controlYouTube("volume-set", null, undefined, 100)).toEqual({ volume: 100, muted: false, changed: true });
		expect(await panel.controlYouTube("volume-up")).toEqual({ volume: 100, muted: false, changed: false });
	});

	it("returns failure when the YouTube player ignores a volume change", async () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		const player = {
			getVolume: () => 40,
			setVolume: vi.fn(),
			isMuted: () => false
		};
		const video = { volume: 1, muted: false, closest: () => player };
		webContents.getURL.mockReturnValue(watchPage);
		webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(runInNewContext(script, {
			URL, location: new URL(watchPage), document: { querySelector: () => video }
		})));

		expect(await panel.controlYouTube("volume-up")).toBe(false);
		expect(player.setVolume).toHaveBeenCalledExactlyOnceWith(50);
		expect(video.volume).toBe(1);
	});

	it("waits for the enabled YouTube Skip button and verifies a transition to the next ad", async () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		const { window } = new JSDOM(`
			<button aria-label="Skip ad">Skip</button>
			<div id="movie_player" class="ad-showing">
				<video class="html5-main-video"></video>
				<button class="ytp-ad-skip-button-modern" disabled>Skip</button>
			</div>
		`, { url: watchPage, runScripts: "outside-only" });
		try {
			const { document } = window;
			const player = document.getElementById("movie_player");
			const button = player.querySelector("button");
			const video = player.querySelector("video");
			const outsideClick = vi.spyOn(document.body.firstElementChild, "click");
			const skip = vi.spyOn(button, "click");
			button.getBoundingClientRect = () => ({ left: 20, right: 150, top: 30, bottom: 65 });
			document.elementFromPoint = () => button;
			video.currentTime = 5.5;
			button.addEventListener("click", () => { video.currentTime = 0; });
			webContents.getURL.mockReturnValue(watchPage);
			webContents.executeJavaScript.mockImplementation((expression) => {
				const state = window.eval(expression);
				if (webContents.executeJavaScript.mock.calls.length === 1) button.disabled = false;
				return Promise.resolve(state);
			});

			expect(await panel.skipAd()).toBe("skipped");
			expect(skip).toHaveBeenCalledOnce();
			expect(outsideClick).not.toHaveBeenCalled();
			expect(player.classList.contains("ad-showing")).toBe(true);
			player.classList.remove("ad-showing");
			expect(await panel.skipAd()).toBe("no-ad");
			expect(skip).toHaveBeenCalledOnce();
		} finally {
			panel.close();
			window.close();
		}
	});

	it("uses the complete dictated phrase only as the encoded YouTube search query", () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "search", query: "  Pilates & mobility #2 / https://example.test  " }, bounds);
		const [view] = WebContentsView.mock.instances;
		expect(view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith("https://www.youtube.com/results?search_query=Pilates+%26+mobility+%232+%2F+https%3A%2F%2Fexample.test");
	});

	it("renumbers modern result cards after scrolling the embedded pane and verifies the new first video", async () => {
		const { panel, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		panel.open({ action: "search", query: "cycling workout" }, bounds);
		const [{ webContents }] = WebContentsView.mock.instances;
		const { window } = new JSDOM(`<main style="overflow-y: auto">${Array.from({ length: 4 }, (_, index) => `
			<yt-lockup-view-model>
				<a class="ytLockupViewModelContentImage" href="/watch?v=video${index}"></a>
				<yt-lockup-metadata-view-model><h3>
					<a class="ytLockupMetadataViewModelTitle" href="/watch?v=video${index}">Cycling workout ${index}</a>
				</h3></yt-lockup-metadata-view-model>
			</yt-lockup-view-model>`).join("")}</main>`, {
			url: webContents.getURL(), runScripts: "outside-only", pretendToBeVisual: true
		});
		window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
		try {
			const { document } = window;
			const scroller = document.querySelector("main");
			const thumbnails = [...document.querySelectorAll(".ytLockupViewModelContentImage")];
			const titles = [...document.querySelectorAll(".ytLockupMetadataViewModelTitle")];
			const picked = vi.fn();
			let scroll = 0;
			let time = 0;
			Object.defineProperty(window, "innerHeight", { value: 300 });
			Object.defineProperties(scroller, {
				scrollHeight: { value: 600 },
				clientHeight: { value: 200 }
			});
			scroller.scrollBy = vi.fn(({ top }) => { scroll += top; });
			window.scrollBy = vi.fn();
			document.elementFromPoint = (_x, y) => {
				if (y >= 260) return null;
				return thumbnails.find((link) => {
					const { top, bottom } = link.getBoundingClientRect();
					return top <= y && y < bottom;
				});
			};
			for (const [index, thumbnail] of thumbnails.entries()) {
				thumbnail.getBoundingClientRect = () => ({ left: 10, right: 240, top: index * 150 + 50 - scroll, bottom: index * 150 + 125 - scroll });
				titles[index].addEventListener("click", (event) => {
					event.preventDefault();
					picked(index);
					window.history.pushState({}, "", titles[index].href);
					const video = document.createElement("video");
					video.className = "html5-main-video";
					Object.defineProperties(video, {
						paused: { value: false },
						readyState: { value: 4 },
						currentTime: { get: () => ++time }
					});
					document.body.append(video);
				});
			}
			webContents.getURL.mockImplementation(() => window.location.href);
			webContents.executeJavaScript.mockImplementation((script) => Promise.resolve(window.eval(script)));
			expect(await panel.waitForResults("cycling workout")).toMatchObject({ count: 2 });
			expect(await panel.results("scroll", 1)).toMatchObject({ count: 2 });
			expect(scroller.scrollBy).toHaveBeenCalledOnce();
			expect(window.scrollBy).not.toHaveBeenCalled();
			expect([...document.querySelectorAll("#magicmirror-youtube-numbers span")].map((badge) => badge.textContent)).toEqual(["1", "2"]);
			expect(await panel.results("select", 1)).toEqual({ id: "video1" });
			expect(picked).toHaveBeenCalledExactlyOnceWith(1);
			expect(await panel.controlYouTube("play", "video1")).toBe(true);
			expect(WebContentsView).toHaveBeenCalledOnce();
		} finally {
			panel.close();
			window.close();
		}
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

	it("fills the mirror with the YouTube player and restores the bottom pane on Escape", async () => {
		const { panel, window, WebContentsView } = makePanel();
		panel.open({ action: "home" }, bounds);
		const [view] = WebContentsView.mock.instances;
		const { webContents } = view;
		webContents.getURL.mockReturnValue(watchPage);
		const document = {
			fullscreenElement: null,
			querySelector: () => ({ closest: () => player }),
			exitFullscreen: vi.fn(() => {
				document.fullscreenElement = null;
				webContents.emit("leave-html-full-screen");
				return Promise.resolve();
			})
		};
		const player = {
			contains: (element) => element === player,
			requestFullscreen: vi.fn(() => {
				document.fullscreenElement = player;
				webContents.emit("enter-html-full-screen");
				return Promise.resolve();
			})
		};
		webContents.executeJavaScript.mockImplementation((script) => runInNewContext(script, {
			URL, location: new URL(watchPage), document
		}));

		expect(await panel.setFullscreen(true)).toBe(true);
		expect(webContents.focus).toHaveBeenCalledOnce();
		expect(webContents.executeJavaScript).toHaveBeenCalledWith(expect.any(String), true);
		expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 800, height: 600 });
		window.getContentBounds.mockReturnValue({ width: 1024, height: 720 });
		window.emit("resize");
		panel.resize({ x: 25, y: 400, width: 990, height: 310 });
		expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1024, height: 720 });
		const preventDefault = vi.fn();
		webContents.emit("before-input-event", { preventDefault }, { type: "keyDown", key: "Escape" });
		expect(preventDefault).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(view.setBounds).toHaveBeenLastCalledWith({ x: 25, y: 400, width: 990, height: 310 }));
		expect(document.exitFullscreen).toHaveBeenCalledOnce();
		expect(panel.opened).toBe(true);
		expect(await panel.setFullscreen(false)).toBe(true);
		expect(document.exitFullscreen).toHaveBeenCalledOnce();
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
		const requestPermission = session.setPermissionRequestHandler.mock.calls[0][0];
		const fullscreen = vi.fn();
		const request = { isMainFrame: true, requestingUrl: watchPage };
		requestPermission(view.webContents, "fullscreen", fullscreen, request);
		requestPermission(view.webContents, "fullscreen", fullscreen, { ...request, isMainFrame: false });
		requestPermission(view.webContents, "fullscreen", fullscreen, { ...request, requestingUrl: "https://example.com/watch?v=test" });
		requestPermission({}, "fullscreen", fullscreen, request);
		requestPermission(view.webContents, "automatic-fullscreen", fullscreen, request);
		expect(fullscreen.mock.calls).toEqual([[true], [false], [false], [false], [false]]);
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
