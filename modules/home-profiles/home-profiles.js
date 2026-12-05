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
		if (notification === "DOM_OBJECTS_CREATED") this.watchArtworkSpace();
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
		this.fitDylanArtwork();
	},

	watchArtworkSpace () {
		this.dashboardContent = document.querySelectorAll(".region.top .module-content, .region.lower.third .module-content");
		const footer = document.querySelectorAll(".region.bottom.bar > .container, .region.bottom.bar > .bottom:not(.center) > .container");
		const observer = new ResizeObserver(() => this.fitDylanArtwork());
		for (const element of [document.body, this.picker, ...this.dashboardContent, ...footer]) observer.observe(element);
	},

	fitDylanArtwork () {
		if (this.activeProfile !== "dylan" || !this.dashboardContent || !this.picker.offsetHeight) return;

		const picker = this.picker.getBoundingClientRect();
		const center = (picker.left + picker.right) / 2;
		const bottom = picker.top - parseFloat(getComputedStyle(this.picker.parentElement).rowGap);
		const gap = 12;
		let size = bottom;
		for (const element of this.dashboardContent) {
			const rect = element.getBoundingClientRect();
			if (!rect.height || rect.top >= bottom) continue;
			// A centered square can fit below the content or in the space beside it.
			const widthBeside = 2 * (Math.max(rect.left - center, center - rect.right) - gap);
			const heightBelow = bottom - rect.bottom - gap;
			size = Math.min(size, Math.max(widthBeside, heightBelow));
		}
		this.images.get("dylan").style.setProperty("--dylan-available-size", `${Math.max(0, size)}px`);
	}
});
