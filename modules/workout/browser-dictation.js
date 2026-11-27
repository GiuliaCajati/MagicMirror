const primaryFields = {
	"https://www.youtube.com": 'input[name="search_query"]',
	"https://www.google.com": 'textarea[name="q"], input[name="q"]',
	"https://google.com": 'textarea[name="q"], input[name="q"]',
	"https://chatgpt.com": 'textarea#prompt-textarea, #prompt-textarea[contenteditable]'
};

// Keep this function self-contained for the isolated world in each managed page.
function focusDictationField (selectors, replaceSearch) {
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
	if (!replaceSearch && canTypeInto(focused)) return true;
	if (!replaceSearch && (focused?.isContentEditable || focused?.matches("input, textarea, select, [contenteditable], iframe, frame"))) return false;

	const selector = selectors[location.origin];
	if (!selector) return false;
	const primary = Array.from(document.querySelectorAll(selector)).filter(canTypeInto);
	if (primary.length !== 1) return false;
	primary[0].focus({ preventScroll: true });
	if (focusedElement() !== primary[0] || !canTypeInto(primary[0])) return false;
	if (replaceSearch) primary[0].select();
	return true;
}

const focusDictationFieldScript = `(${focusDictationField.toString()})(${JSON.stringify(primaryFields)})`;
const replaceSearchFieldScript = `(${focusDictationField.toString()})(${JSON.stringify(primaryFields)}, true)`;

module.exports = { focusDictationFieldScript, replaceSearchFieldScript };
