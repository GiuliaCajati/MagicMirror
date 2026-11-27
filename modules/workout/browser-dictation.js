const primaryFields = {
	"https://www.youtube.com": 'input[name="search_query"]',
	"https://www.google.com": 'textarea[name="q"], input[name="q"]',
	"https://google.com": 'textarea[name="q"], input[name="q"]',
	"https://chatgpt.com": 'textarea#prompt-textarea, #prompt-textarea[contenteditable]'
};

// Keep this function self-contained for the isolated world in each managed page.
function dictationField (selectors, action) {
	if (window.top !== window || !["http:", "https:"].includes(location.protocol) || document.readyState === "loading") return false;

	function focusedElement () {
		let element = document.activeElement;
		while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
		return element;
	}

	function canTypeInto (field) {
		if (!field || typeof field.focus !== "function" || !field.getClientRects().length) return false;
		if (getComputedStyle(field).visibility !== "visible" || field.closest('[inert], [aria-hidden="true"], [aria-disabled="true"], [aria-readonly="true"]')) return false;
		if (field.matches("input, textarea")) {
			if (field.matches(":disabled, [readonly]")) return false;
			if (field.matches("input") && !["text", "search"].includes(field.type)) return false;
		} else if (!field.isContentEditable) return false;

		const metadata = ["name", "id", "autocomplete", "aria-label", "placeholder", "inputmode"]
			.map((attribute) => field.getAttribute(attribute) ?? "").join(" ");
		if (/password|passcode|one[-_ ]*time[-_ ]*code|credit[-_ ]*card|card[-_ ]*(number|code|cvv|cvc)|\bcc[-_][\w-]+|security[-_ ]*code|\b(otp|pin|cvv|cvc|ssn|username|login|email|tel|numeric)\b/i.test(metadata)) return false;
		const form = field.form ?? field.closest("form");
		return !form?.querySelector('input[type="password"], input[autocomplete~="one-time-code"]');
	}

	const focused = focusedElement();
	if (action === "focus" && canTypeInto(focused)) return true;
	if (action === "focus" && (focused?.isContentEditable || focused?.matches("input, textarea, select, [contenteditable], iframe, frame"))) return false;

	const selector = selectors[location.origin];
	if (!selector) return false;
	const candidates = Array.from(document.querySelectorAll(selector)).filter(canTypeInto);
	let field;
	let preventScroll = true;
	if (action === "focus") {
		if (candidates.length !== 1) return false;
		[field] = candidates;
	} else {
		// Google can render several search boxes, including a second form offscreen.
		const visible = candidates.filter((candidate) => Array.from(candidate.getClientRects()).some((rect) =>
			rect.right > 0 && rect.bottom > 0 && rect.left < window.innerWidth && rect.top < window.innerHeight));
		const isSearchBox = (candidate) => {
			const actionUrl = URL.parse(candidate.form?.action ?? "");
			return actionUrl?.origin === location.origin && actionUrl.pathname === "/search";
		};
		field = visible.includes(focused) ? focused : visible.find(isSearchBox) ?? visible[0];
		if (!field && action === "replace") {
			field = candidates.find(isSearchBox);
			preventScroll = false;
		}
		if (!field) return false;
		if (action === "read") return field.value.trim();
	}

	field.focus({ preventScroll });
	if (focusedElement() !== field || !canTypeInto(field)) return false;
	if (action === "replace") field.select();
	return true;
}

const googleFields = Object.fromEntries(Object.entries(primaryFields).filter(([origin]) => origin.endsWith("google.com")));
const dictationScript = (fields, action) => `(${dictationField.toString()})(${JSON.stringify(fields)}, ${JSON.stringify(action)})`;
const focusDictationFieldScript = dictationScript(primaryFields, "focus");
const replaceSearchFieldScript = dictationScript(googleFields, "replace");
const readGoogleSearchFieldScript = dictationScript(googleFields, "read");

module.exports = { focusDictationFieldScript, readGoogleSearchFieldScript, replaceSearchFieldScript };
