import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import browserModule from "../../../../modules/workout/youtube-browser";
import panelModule from "../../../../modules/workout/youtube-panel";

const { YouTubeBrowser } = browserModule;
const { YouTubePanel } = panelModule;
const watchUrl = "https://www.youtube.com/watch?v=video";

/**
 * Model an instant scroll with viewport metrics that JSDOM does not calculate.
 * @param {Element} element Scrollable element.
 * @param {number} clientHeight Element viewport height.
 * @param {number} scrollHeight Full height of the element's content.
 */
function mockScroller (element, clientHeight, scrollHeight) {
	Object.defineProperties(element, {
		clientHeight: { value: clientHeight },
		scrollHeight: { value: scrollHeight }
	});
	element.scrollBy = vi.fn(({ top }) => {
		element.scrollTop = Math.max(0, Math.min(scrollHeight - clientHeight, element.scrollTop + top));
	});
}

/**
 * Evaluate renderer functions in a watch page with separately controlled scroll geometry.
 * @param {string} html HTML to display.
 * @param {string} url Page URL.
 * @returns {Window} JSDOM window.
 */
function makePage (html, url = watchUrl) {
	const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
	Object.defineProperty(window, "innerHeight", { value: 400 });
	Object.defineProperty(window.document, "scrollingElement", { value: window.document.documentElement });
	mockScroller(window.document.scrollingElement, 400, 3000);
	return window;
}

describe("YouTube recommendation scrolling", () => {
	it("scrolls a native sidebar independently in the embedded player", async () => {
		const window = makePage(`
			<div id="movie_player"></div>
			<ytd-watch-next-secondary-results-renderer>
				<section style="overflow-y: auto" id="items"><a href="/watch?v=next">Next</a></section>
			</ytd-watch-next-secondary-results-renderer>
		`);
		try {
			const { document } = window;
			const list = document.querySelector("ytd-watch-next-secondary-results-renderer");
			const rail = document.getElementById("items");
			list.getBoundingClientRect = () => ({ width: 240, height: 380, top: 20, bottom: 400 });
			rail.getBoundingClientRect = list.getBoundingClientRect;
			mockScroller(rail, 380, 615);
			const panel = new YouTubePanel();
			const executeJavaScript = vi.fn((expression) => Promise.resolve(window.eval(expression)));
			panel.view = {
				webContents: { getURL: () => watchUrl, isDestroyed: () => false, isLoadingMainFrame: () => false, executeJavaScript }
			};

			expect(await panel.scrollSidebar(1)).toBe("scrolled");
			expect(rail.scrollTop).toBe(228);
			expect(await panel.scrollSidebar(1)).toBe("scrolled");
			expect(await panel.scrollSidebar(1)).toBe("edge");
			expect(rail.scrollTop).toBe(235);
			expect(await panel.scrollSidebar(-1)).toBe("scrolled");
			expect(rail.scrollTop).toBe(7);
			expect(document.scrollingElement.scrollBy).not.toHaveBeenCalled();

			Object.defineProperty(document, "fullscreenElement", { value: document.getElementById("movie_player") });
			expect(await panel.scrollSidebar(1)).toBe("fullscreen");
			expect(rail.scrollTop).toBe(7);
			expect(await panel.scrollSidebar(1, AbortSignal.abort())).toBe("unavailable");
			expect(executeJavaScript).toHaveBeenCalledTimes(5);
		} finally {
			window.close();
		}
	});

	it("brings the stacked recommendations into view and stops at the list edge in Chromium", async () => {
		const window = makePage(`
			<div id="masthead-container"></div>
			<div id="movie_player"></div>
			<section id="related"><a href="/watch?v=next">Next</a></section>
		`);
		try {
			const { document } = window;
			const { scrollingElement: page } = document;
			document.getElementById("masthead-container").getBoundingClientRect = () => ({ bottom: 50 });
			document.getElementById("related").getBoundingClientRect = () => ({
				width: 400, height: 600, top: 500 - page.scrollTop, bottom: 1100 - page.scrollTop
			});
			const evaluate = vi.fn((_id, fn, args) => Promise.resolve(window.eval(`(${fn.toString()})(${JSON.stringify(args[0])})`)));
			const browser = new YouTubeBrowser();
			browser.withCurrent = (run) => run({ targetId: "youtube-tab", evaluate });

			expect(await browser.scrollSidebar(1)).toBe("scrolled");
			expect(page.scrollTop).toBe(450);
			expect(await browser.scrollSidebar(1)).toBe("scrolled");
			expect(await browser.scrollSidebar(1)).toBe("scrolled");
			expect(page.scrollTop).toBe(700);
			expect(await browser.scrollSidebar(1)).toBe("edge");
			expect(await browser.scrollSidebar(-1)).toBe("scrolled");
			expect(await browser.scrollSidebar(-1)).toBe("scrolled");
			expect(await browser.scrollSidebar(-1)).toBe("edge");
			expect(page.scrollTop).toBe(450);
			expect(evaluate).toHaveBeenCalledWith("youtube-tab", expect.any(Function), [1]);

			window.history.replaceState({}, "", "/results?search_query=next");
			page.scrollBy.mockClear();
			expect(await browser.scrollSidebar(1)).toBe("unavailable");
			expect(page.scrollBy).not.toHaveBeenCalled();
		} finally {
			window.close();
		}
	});
});
