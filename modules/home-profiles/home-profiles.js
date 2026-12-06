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
		return ["home-profiles.css", "dylan-animation.css"];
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
		if (notification === "DOM_OBJECTS_CREATED") this.publishProfile();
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
		this.publishProfile();
	},

	publishProfile () {
		if (this.activeProfile === "dylan" && !this.dylanAnimation) this.prepareDylanAnimation();
		this.sendNotification("HOME_PROFILE_CHANGED", this.activeProfile);
	},

	prepareDylanAnimation () {
		const artwork = document.createElement("div");
		artwork.className = "dylan-animation";
		artwork.setAttribute("aria-hidden", "true");
		artwork.innerHTML = `
			<div class="dylan-stage">
				<div class="dylan-cable"></div>
				<div class="dylan-shadow"></div>
				<div class="dylan-person">
					<div class="dylan-sprite dylan-lift-pose"></div>
					<div class="dylan-sprite dylan-return-pose"></div>
				</div>
				<div class="dylan-flowers">
					<div class="dylan-sling"></div>
					<div class="dylan-sprite dylan-bouquet"></div>
				</div>
				<div class="dylan-balloon">
					<div class="dylan-sprite dylan-balloon-art"></div>
					<div class="dylan-string"></div>
				</div>
			</div>`;
		const stage = artwork.firstElementChild;
		const scene = new Image();
		scene.alt = "";
		scene.src = new URL("assets/profiles/dylan-animation-scene.png", document.baseURI).href;
		stage.prepend(scene);
		const sprites = new Image();
		sprites.src = new URL("assets/profiles/dylan-animation-sprites.png", document.baseURI).href;
		stage.style.setProperty("--dylan-sprites", `url("${sprites.src}")`);
		this.dylanAnimation = artwork;
		document.body.append(artwork);

		Promise.all([scene.decode(), sprites.decode()]).then(() => {
			artwork.classList.add("is-ready");
		}).catch((error) => {
			artwork.remove();
			this.dylanAnimation = null;
			Log.warn("Could not load Dylan’s animated artwork", error);
		});
	}
});
