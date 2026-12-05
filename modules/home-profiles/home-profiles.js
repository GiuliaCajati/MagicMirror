const homeProfiles = { home: "Home", giulia: "Giulia", dylan: "Dylan" };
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
		const picker = document.createElement("select");
		picker.className = "home-profile-picker";
		picker.setAttribute("aria-label", "Home screen profile");
		picker.addEventListener("change", () => this.switchProfile(picker.value));

		for (const [id, name] of Object.entries(homeProfiles)) {
			const option = document.createElement("option");
			option.value = id;
			option.textContent = name;
			picker.append(option);
		}

		picker.value = this.activeProfile;
		this.picker = picker;
		return picker;
	},

	notificationReceived (notification, profile) {
		if (notification === "DOM_OBJECTS_CREATED") this.sendNotification("HOME_PROFILE_CHANGED", this.activeProfile);
		else if (notification === "SWITCH_HOME_PROFILE") this.switchProfile(profile);
	},

	switchProfile (profile) {
		if (!Object.hasOwn(homeProfiles, profile)) return;
		this.activeProfile = profile;
		if (this.picker) this.picker.value = profile;
		try {
			window.localStorage.setItem(homeProfileStorageKey, profile);
		} catch (error) {
			Log.warn("Could not save the home profile", error);
		}
		this.sendNotification("HOME_PROFILE_CHANGED", profile);
	}
});
