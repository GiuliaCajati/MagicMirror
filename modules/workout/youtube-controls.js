const { setTimeout: delay } = require("node:timers/promises");

// These functions run in the managed browser. Keep their origin checks inside the page.
function controlVideo (action, expectedId, value) {
	if (location.origin !== "https://www.youtube.com") return null;
	const shortId = location.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
	const id = location.pathname === "/watch" ? new URL(location.href).searchParams.get("v") : shortId;
	if (!id || (expectedId && id !== expectedId)) return null;
	const video = (shortId && document.querySelector("ytd-reel-video-renderer[is-active] video.html5-main-video"))
		|| document.querySelector("video.html5-main-video");
	if (!video) return null;
	const player = video.closest?.("#movie_player, .html5-video-player");
	const playerId = player?.getVideoData?.()?.video_id;
	const volumeAction = action.startsWith("volume-") || action === "mute" || action === "unmute";
	if (playerId && playerId !== id && (expectedId || !volumeAction)) return null;
	if (volumeAction) {
		// YouTube can control volume separately from the video element.
		const playerVolume = player?.getVolume?.();
		const playerMuted = player?.isMuted?.();
		const playerControlsVolume = Number.isFinite(playerVolume) && typeof player.setVolume === "function";
		const playerControlsMute = typeof playerMuted === "boolean" && typeof player.mute === "function" && typeof player.unMute === "function";
		const volume = Math.round(playerControlsVolume ? playerVolume : video.volume * 100);
		const muted = playerControlsMute ? playerMuted : Boolean(video.muted);
		if (!Number.isFinite(volume)) return null;
		if (action === "volume-status") return { id, volume, muted };

		let targetVolume = volume;
		let targetMuted = muted;
		const step = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 10;
		switch (action) {
			case "volume-up": targetVolume += step; targetMuted = false; break;
			case "volume-down": targetVolume -= step; break;
			case "volume-set":
				if (!Number.isFinite(value)) return null;
				targetVolume = value;
				if (value > 0) targetMuted = false;
				break;
			case "mute": targetMuted = true; break;
			case "unmute": targetMuted = false; break;
			default: return null;
		}
		targetVolume = Math.min(100, Math.max(0, Math.round(targetVolume)));
		try {
			if (targetVolume !== volume) {
				if (playerControlsVolume) player.setVolume(targetVolume);
				else video.volume = targetVolume / 100;
			}
			if (targetMuted !== muted) {
				if (!playerControlsMute) video.muted = targetMuted;
				else if (targetMuted) player.mute();
				else player.unMute();
			}
		} catch {
			// Read back the outcome even if the player threw during the request.
		}
		return { id, volume: targetVolume, muted: targetMuted, changed: targetVolume !== volume || targetMuted !== muted };
	}
	switch (action) {
		case "play":
			if (video.paused) video.play().catch(() => {});
			break;
		case "pause": video.pause(); break;
		case "rewind": video.currentTime = Math.max(0, video.currentTime - 30); break;
		case "advance": video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 30); break;
	}
	return {
		id,
		time: video.currentTime,
		playing: !video.paused && !video.ended && video.readyState >= 2 && !video.closest?.(".ad-showing, .ad-interrupting")
	};
}

function isYouTubeVideoPlaying () {
	if (location.origin !== "https://www.youtube.com") return false;
	const selector = /^\/shorts\/[^/]+/.test(location.pathname)
		? "ytd-reel-video-renderer[is-active] video.html5-main-video"
		: location.pathname === "/watch"
			? "#movie_player video.html5-main-video"
			: "ytd-miniplayer[active] video.html5-main-video, #movie_player.ytp-player-minimized video.html5-main-video";
	const video = document.querySelector(selector);
	return Boolean(video && !video.paused && !video.ended && video.readyState >= 2);
}

async function setVideoFullscreen (enabled) {
	if (location.origin !== "https://www.youtube.com") return false;
	const shorts = /^\/shorts\/[^/]+/.test(location.pathname);
	if (!shorts && (location.pathname !== "/watch" || !new URL(location.href).searchParams.get("v"))) return false;
	if (!enabled) {
		if (document.fullscreenElement) await document.exitFullscreen();
		return !document.fullscreenElement;
	}

	const video = (shorts && document.querySelector("ytd-reel-video-renderer[is-active] video.html5-main-video"))
		|| document.querySelector("video.html5-main-video");
	const player = video?.closest("#movie_player, .html5-video-player");
	if (!player) return false;
	if (document.fullscreenElement && player.contains(document.fullscreenElement)) return true;
	await player.requestFullscreen();
	return document.fullscreenElement === player;
}

function inspectYouTubeAd (expectedId, click) {
	if (location.origin !== "https://www.youtube.com") return null;
	const shortId = location.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
	const id = location.pathname === "/watch" ? new URL(location.href).searchParams.get("v") : shortId;
	if (!id || (expectedId && id !== expectedId)) return null;
	const video = (shortId && document.querySelector("ytd-reel-video-renderer[is-active] video.html5-main-video"))
		|| document.querySelector("video.html5-main-video");
	const player = video?.closest("#movie_player, .html5-video-player");
	if (!player) return null;
	if (!player.matches(".ad-showing, .ad-interrupting")) return { id, active: false };

	const state = { id, active: true, source: video.currentSrc, time: video.currentTime, adId: player.getVideoData?.()?.video_id };
	if (!click) return state;

	const skipButtons = 'button.ytp-skip-ad-button, button.ytp-ad-skip-button, button.ytp-ad-skip-button-modern, button[aria-label="Skip ad" i], button[aria-label="Skip ads" i]';
	for (const button of player.querySelectorAll(skipButtons)) {
		if (button.matches(":disabled") || button.closest('[aria-disabled="true"], [aria-hidden="true"], [hidden], [inert]')) continue;
		if (button.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
		const { visibility, opacity, pointerEvents } = getComputedStyle(button);
		if (visibility !== "visible" || opacity === "0" || pointerEvents === "none") continue;
		const rect = button.getBoundingClientRect();
		const left = Math.max(0, rect.left);
		const right = Math.min(innerWidth, rect.right);
		const top = Math.max(0, rect.top);
		const bottom = Math.min(innerHeight, rect.bottom);
		if (left >= right || top >= bottom || !button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) continue;
		button.click();
		return { ...state, clicked: true };
	}
	return state;
}

async function waitForYouTubeAdSkip (inspect, signal, stillOpen) {
	let videoId;
	let clicked;
	let deadline = Date.now() + 6000;
	try {
		while (!signal?.aborted && stillOpen() && Date.now() < deadline) {
			const state = await inspect(videoId, !clicked);
			if (signal?.aborted || !stillOpen() || !state) return "unavailable";
			videoId = state.id;
			if (!state.active) return clicked ? "skipped" : "no-ad";
			if (clicked) {
				// A new ad can begin immediately after the current one was skipped.
				if ((state.source && clicked.source && state.source !== clicked.source)
					|| (state.adId && clicked.adId && state.adId !== clicked.adId)
					|| state.time < clicked.time - 0.5) return "skipped";
			} else if (state.clicked) {
				clicked = state;
				deadline = Date.now() + 2000;
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) break;
			await delay(Math.min(200, remaining), undefined, { signal });
		}
	} catch {
		return "unavailable";
	}
	return signal?.aborted || !stillOpen() || !videoId || clicked ? "unavailable" : "not-skippable";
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
		const center = (left + right) / 2;
		const visibleY = [(top + bottom) / 2, top + 9, bottom - 9]
			.find((y) => element.contains(document.elementFromPoint(center, y)));
		if (visibleY === undefined) return null;
		const corner = document.elementFromPoint(left + 12, top + 9);
		return { left, top, badgeTop: element.contains(corner) ? top : visibleY - 9 };
	};

	const cardSelector = "ytd-video-renderer, ytd-grid-video-renderer, ytd-rich-item-renderer, yt-lockup-view-model, ytd-reel-item-renderer, yt-shorts-lockup-view-model, yt-shorts-lockup-view-model-v2";
	const titleSelector = 'a[id="video-title"][href], a[id="video-title-link"][href], yt-lockup-metadata-view-model h3 a[href], a[class*="MetadataViewModelTitle"][href], a[class*="metadata-view-model"][class*="__title"][href]';
	const videoId = (link) => {
		const url = link && URL.parse(link.href);
		if (url?.origin !== location.origin) return null;
		return url.pathname === "/watch" ? url.searchParams.get("v") : url.pathname.match(/^\/shorts\/([^/]+)/)?.[1];
	};
	let overlay = document.getElementById("magicmirror-youtube-numbers");
	const render = () => {
		if (location.pathname !== "/results") {
			overlay.replaceChildren();
			overlay.mirrorResults = [];
			return [];
		}
		const results = [];
		const seen = new Set();
		for (const card of document.querySelectorAll(cardSelector)) {
			const links = [...card.querySelectorAll('a[href*="/watch"], a[href*="/shorts/"]')].filter(videoId);
			const link = links.find((candidate) => candidate.matches(titleSelector))
				?? links.find((candidate) => candidate.textContent.trim() || candidate.getAttribute("aria-label") || candidate.getAttribute("title"));
			if (!link || seen.has(link)) continue;
			seen.add(link);
			const id = videoId(link);
			const title = (link.getAttribute("title") || link.textContent.trim() || link.getAttribute("aria-label") || "").trim();
			const thumbnail = links.find((candidate) => candidate !== link && videoId(candidate) === id);
			const position = findVisible(thumbnail) ?? findVisible(link);
			if (title && position) results.push({ ...position, title, id, link, thumbnail });
		}
		results.sort((a, b) => a.top - b.top || a.left - b.left);
		const badges = results.map(({ left, badgeTop }, index) => {
			const badge = document.createElement("span");
			badge.textContent = String(index + 1);
			Object.assign(badge.style, {
				position: "absolute", left: `${left + 4}px`, top: `${Math.min(badgeTop + 3, innerHeight - 34)}px`,
				padding: "3px 8px", borderRadius: "5px", background: "#111", color: "#fff",
				font: "bold 20px system-ui", border: "2px solid white"
			});
			return badge;
		});
		overlay.replaceChildren(...badges);
		overlay.mirrorResults = results;
		return results;
	};

	if (!overlay) {
		overlay = document.createElement("div");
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

	if (action === "scroll") {
		// Results can scroll inside an element when the browser is in the workout pane.
		let ancestor = overlay.mirrorResults?.[0]?.link ?? document.querySelector(cardSelector) ?? document.querySelector("ytd-search");
		while (ancestor && ancestor !== document.body) {
			if (ancestor.scrollHeight > ancestor.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(ancestor).overflowY)) break;
			ancestor = ancestor.parentElement;
		}
		const scroller = ancestor && ancestor !== document.body ? ancestor : window;
		const height = scroller === window ? innerHeight : Math.min(scroller.clientHeight, innerHeight);
		scroller.scrollBy({ top: value * Math.round(height * 0.6), behavior: "instant" });
	}
	// Use the assignments the user actually saw. The scroll observer refreshes them as the view moves.
	const results = action === "select" && overlay.mirrorResults ? overlay.mirrorResults : render();
	if (action !== "select") return { count: results.length, query: new URLSearchParams(location.search).get("search_query") };

	const query = typeof value === "string" ? normalize(value) : "";
	const matches = results.map(({ title }, index) => ({ number: index + 1, title }))
		.filter(({ number, title }) => typeof value === "number" ? number === value : query && normalize(title).includes(query));
	if (matches.length !== 1) return { matches };
	const result = results[matches[0].number - 1];
	if (!result.link.isConnected || (!findVisible(result.thumbnail) && !findVisible(result.link))) {
		render();
		return { changed: true };
	}
	result.link.click();
	return { id: result.id };
}

function youtubeScreen (url) {
	if (url?.origin === "https://consent.youtube.com" || (url?.origin === "https://consent.google.com"
		&& URL.parse(url.searchParams.get("continue") ?? "")?.origin === "https://www.youtube.com")) return "youtube";
	if (url?.origin !== "https://www.youtube.com") return null;
	if (url.pathname === "/results") return "youtube-results";
	if (url.pathname === "/watch" || url.pathname.startsWith("/shorts/")) return "youtube-video";
	return "youtube";
}

function scrollYouTubeSidebar (direction) {
	if (location.origin !== "https://www.youtube.com" || location.pathname !== "/watch" || ![1, -1].includes(direction)) return "unavailable";
	if (document.fullscreenElement) return "fullscreen";

	// YouTube can put recommendations in a scrollable rail or below the player in the page flow.
	const visible = (selector) => [...document.querySelectorAll(selector)].find((element) => {
		const { width, height } = element.getBoundingClientRect();
		return width > 0 && height > 0 && getComputedStyle(element).visibility === "visible";
	});
	const recommendations = visible("ytd-watch-next-secondary-results-renderer") ?? visible("#related");
	const page = document.scrollingElement;
	if (!recommendations || !page) return "unavailable";
	let scroller = recommendations.querySelector('a[href*="/watch?"], a[href*="/shorts/"]') ?? recommendations;
	while (scroller && scroller !== document.body && scroller !== page) {
		if (scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight
			&& /^(auto|scroll|overlay)$/.test(getComputedStyle(scroller).overflowY)) break;
		scroller = scroller.parentElement;
	}
	if (!scroller || scroller === document.body) scroller = page;

	const height = Math.min(innerHeight, scroller.clientHeight);
	if (height <= 0) return "unavailable";
	const before = scroller.scrollTop;
	let next = before + direction * Math.round(height * 0.6);
	const player = document.querySelector("#movie_player");
	if (scroller === page || (player && scroller.contains(player))) {
		const viewportTop = scroller === page ? 0 : scroller.getBoundingClientRect().top;
		const headerBottom = document.getElementById("masthead-container")?.getBoundingClientRect().bottom ?? 0;
		const top = Math.min(viewportTop + height - 1, Math.max(viewportTop, headerBottom));
		const { top: listTop, bottom: listBottom } = recommendations.getBoundingClientRect();
		const start = before + listTop - top;
		const end = Math.max(start, before + listBottom - viewportTop - height);
		if (direction > 0) {
			if (listTop >= viewportTop + height) next = start;
			next = Math.max(before, Math.min(next, end));
		} else {
			next = Math.min(before, Math.max(next, start));
		}
	} else {
		const { top, bottom } = scroller.getBoundingClientRect();
		if ((direction > 0 && top >= innerHeight) || (direction < 0 && bottom <= 0)) {
			scroller.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
			return scroller.getBoundingClientRect().top !== top ? "scrolled" : "edge";
		}
	}

	if (Math.abs(next - before) < 1) return "edge";
	scroller.scrollBy({ top: next - before, behavior: "instant" });
	return Math.abs(scroller.scrollTop - before) >= 1 ? "scrolled" : "edge";
}

function searchFieldValue (origin) {
	if (location.origin !== origin) return "";
	const selector = origin === "https://www.youtube.com" ? 'input[name="search_query"]' : 'textarea[name="q"], input[name="q"]';
	return Array.from(document.querySelectorAll(selector)).find((input) => !input.disabled && input.getClientRects().length)?.value.trim() ?? "";
}

async function waitForYouTubeResults (read, query, signal) {
	const until = Date.now() + 6500;
	let results;
	do {
		if (signal?.aborted) return null;
		results = await read().catch(() => null);
		if (results && results.query === query && results.count > 0) return results;
		await delay(200, undefined, { signal });
	} while (Date.now() < until);
	return results?.query === query ? results : null;
}

async function verifyYouTubePlayback (read, action, signal, stillOpen) {
	if (action.startsWith("volume-") || action === "mute" || action === "unmute") {
		let requested;
		for (let attempt = 0; attempt < 6; attempt++) {
			if (signal?.aborted || !stillOpen()) return false;
			const state = await read(requested ? "volume-status" : action).catch(() => null);
			if (signal?.aborted || !stillOpen()) return false;
			if (state) {
				if (action === "volume-status") return { volume: state.volume, muted: state.muted, changed: false };
				if (requested && state.id !== requested.id) return false;
				if (requested && state.volume === requested.volume && state.muted === requested.muted) {
					return { volume: state.volume, muted: state.muted, changed: requested.changed };
				}
				requested ??= state;
			}
			if (attempt < 5) await delay(180, undefined, { signal });
		}
		return false;
	}
	const until = Date.now() + 10_000;
	let previous;
	do {
		if (signal?.aborted || !stillOpen()) return false;
		const state = await read().catch(() => null);
		if (action !== "play") return Boolean(state);
		// Confirm the requested video's clock advances outside an ad.
		if (state?.playing && previous?.playing && state.id === previous.id && state.time > previous.time) return true;
		previous = state;
		await delay(350, undefined, { signal });
	} while (Date.now() < until);
	return false;
}

module.exports = { controlVideo, inspectYouTubeAd, isYouTubeVideoPlaying, scrollYouTubeSidebar, searchFieldValue, setVideoFullscreen, verifyYouTubePlayback, visibleResults, waitForYouTubeAdSkip, waitForYouTubeResults, youtubeScreen };
