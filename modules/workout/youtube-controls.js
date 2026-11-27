// These functions run in the managed browser. Keep their origin checks inside the page.
function controlVideo (action, expectedId) {
	if (location.origin !== "https://www.youtube.com") return null;
	const id = location.pathname === "/watch" ? new URL(location.href).searchParams.get("v")
		: location.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
	if (!id || (expectedId && id !== expectedId)) return null;
	const video = document.querySelector("video.html5-main-video");
	if (!video) return null;
	const playerId = video.closest?.("#movie_player")?.getVideoData?.()?.video_id;
	if (playerId && playerId !== id) return null;
	switch (action) {
		case "play":
			if (video.paused) video.play().catch(() => {});
			break;
		case "pause": video.pause(); break;
		case "rewind": video.currentTime = Math.max(0, video.currentTime - 30); break;
		case "advance": video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 30); break;
		case "volume-up": video.volume = Math.min(1, video.volume + 0.1); video.muted = false; break;
		case "volume-down": video.volume = Math.max(0, video.volume - 0.1); break;
	}
	return {
		id,
		time: video.currentTime,
		playing: !video.paused && !video.ended && video.readyState >= 2 && !video.closest?.(".ad-showing, .ad-interrupting")
	};
}

function visibleResults (action, value) {
	if (location.origin !== "https://www.youtube.com" || location.pathname !== "/results" || !document.body) return null;

	const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const findVisible = (element) => {
		if (!element) return null;
		const rect = element.getBoundingClientRect();
		const left = Math.max(0, rect.left);
		const top = Math.max(0, rect.top);
		const right = Math.min(innerWidth, rect.right);
		const bottom = Math.min(innerHeight, rect.bottom);
		if (right - left < 24 || bottom - top < 18) return null;
		// A sticky header, consent dialog, or other element can cover a result.
		const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
		if (!element.contains(hit)) return null;
		const corner = document.elementFromPoint(left + 12, top + 9);
		return { left, top, badgeTop: element.contains(corner) ? top : (top + bottom) / 2 - 9 };
	};

	const render = () => {
		const overlay = document.getElementById("magicmirror-youtube-numbers");
		if (location.pathname !== "/results") {
			overlay?.replaceChildren();
			return [];
		}
		const results = [];
		const seen = new Set();
		for (const card of document.querySelectorAll("ytd-video-renderer, ytd-grid-video-renderer, ytd-rich-item-renderer")) {
			const link = card.querySelector('a[id="video-title"][href], a[id="video-title-link"][href]');
			if (!link || seen.has(link)) continue;
			seen.add(link);
			const url = new URL(link.href);
			const id = url.searchParams.get("v");
			const title = (link.getAttribute("title") || link.textContent).trim();
			if (url.origin !== location.origin || url.pathname !== "/watch" || !id || !title) continue;
			const position = findVisible(card.querySelector('a[id="thumbnail"]')) ?? findVisible(link);
			if (position) results.push({ ...position, title, id, link });
		}
		results.sort((a, b) => a.top - b.top || a.left - b.left);
		const badges = results.map(({ left, badgeTop }, index) => {
			const badge = document.createElement("span");
			badge.textContent = String(index + 1);
			Object.assign(badge.style, {
				position: "absolute", left: `${left + 4}px`, top: `${badgeTop + 3}px`,
				padding: "3px 8px", borderRadius: "5px", background: "#111", color: "#fff",
				font: "bold 20px system-ui", border: "2px solid white"
			});
			return badge;
		});
		overlay?.replaceChildren(...badges);
		return results;
	};

	if (!document.getElementById("magicmirror-youtube-numbers")) {
		const overlay = document.createElement("div");
		overlay.id = "magicmirror-youtube-numbers";
		overlay.setAttribute("aria-hidden", "true");
		Object.assign(overlay.style, { position: "fixed", inset: "0", zIndex: "2147483646", pointerEvents: "none" });
		document.body.append(overlay);
		let frame;
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = null;
				render();
			});
		};
		window.addEventListener("scroll", schedule, { capture: true, passive: true });
		window.addEventListener("resize", schedule);
		new MutationObserver((changes) => {
			if (changes.some(({ target }) => !overlay.contains(target))) schedule();
		}).observe(document.body, { childList: true, subtree: true });
	}

	if (action === "scroll") window.scrollBy({ top: value * Math.round(innerHeight * 0.6), behavior: "instant" });
	const results = render();
	const choices = results.map(({ title }, index) => ({ number: index + 1, title }));
	if (action !== "select") return { count: results.length, query: new URLSearchParams(location.search).get("search_query") };

	const query = typeof value === "string" ? normalize(value) : "";
	const matches = typeof value === "number" ? choices.filter(({ number }) => number === value)
		: choices.filter(({ title }) => query && normalize(title).includes(query));
	if (matches.length !== 1) return { matches };
	const result = results[matches[0].number - 1];
	result.link.click();
	return { id: result.id };
}

module.exports = { controlVideo, visibleResults };
