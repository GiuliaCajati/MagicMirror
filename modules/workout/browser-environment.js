const { readdirSync } = require("node:fs");

function browserEnvironment (inherited) {
	const env = { ...inherited };
	env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`;
	if (!env.WAYLAND_DISPLAY && !env.DISPLAY) {
		try {
			const sockets = readdirSync(env.XDG_RUNTIME_DIR, { withFileTypes: true });
			env.WAYLAND_DISPLAY = sockets.find((entry) => entry.isSocket() && /^wayland-\d+$/.test(entry.name))?.name;
		} catch {
			// The caller can report when the user has no running desktop session.
		}
	}
	return env;
}

module.exports = { browserEnvironment };
