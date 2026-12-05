const homeProfiles = {
	giulia: { name: "Giulia", artwork: "camogli-harbor.png", description: "Camogli harbor", width: 1817, height: 866 },
	dylan: { name: "Dylan", artwork: "dylan-crane.png", description: "Crane artwork", width: 1254, height: 1254 }
};
const homeProfileStorageKey = "magicmirror.homeProfile";

Module.register("home-profiles", {
	activeProfile: "giulia",

	start () {
		try {
			const saved = window.localStorage.getItem(homeProfileStorageKey);
			if (Object.hasOwn(homeProfiles, saved)) this.activeProfile = saved;
		} catch (error) {
			Log.warn("Could not read the saved home profile", error);
		}
	},

	getStyles () {
		return ["home-profiles.css"];
	},

	getDom () {
		const view = document.createElement("div");
		view.className = "home-profile";

		const picker = document.createElement("select");
		picker.className = "home-profile-picker";
		picker.setAttribute("aria-label", "Home screen profile");
		picker.addEventListener("change", () => this.switchProfile(picker.value));
		this.picker = picker;
		this.images = new Map();

		for (const [id, { name, artwork, description, width, height }] of Object.entries(homeProfiles)) {
			const image = document.createElement("img");
			image.className = `home-profile-art home-profile-art--${id}`;
			image.src = new URL(`assets/profiles/${artwork}`, document.baseURI).href;
			image.alt = description;
			image.width = width;
			image.height = height;
			this.images.set(id, image);
			view.append(image);

			const option = document.createElement("option");
			option.value = id;
			option.textContent = name;
			picker.append(option);
		}

		this.renderProfile();
		view.append(picker);
		return view;
	},

	notificationReceived (notification, profile) {
		if (notification === "SWITCH_HOME_PROFILE") this.switchProfile(profile);
	},

	switchProfile (profile) {
		if (!Object.hasOwn(homeProfiles, profile)) return;
		this.activeProfile = profile;
		this.renderProfile();
		try {
			window.localStorage.setItem(homeProfileStorageKey, profile);
		} catch (error) {
			Log.warn("Could not save the home profile", error);
		}
	},

	renderProfile () {
		if (!this.picker) return;
		this.picker.value = this.activeProfile;
		for (const [id, image] of this.images) image.hidden = id !== this.activeProfile;
	}
});
