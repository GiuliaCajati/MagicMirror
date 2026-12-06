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
		else if (notification === "CALENDAR_PANEL_OPEN" || notification === "WORKOUT_PANEL_OPEN") this.dylanAnimation?.classList.remove("is-playing");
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
		if (this.activeProfile !== "dylan") this.dylanAnimation?.classList.remove("is-playing");
		else if (!this.dylanAnimation) this.prepareDylanAnimation();
		this.sendNotification("HOME_PROFILE_CHANGED", this.activeProfile);
	},

	prepareDylanAnimation () {
		const artwork = document.createElement("div");
		artwork.className = "dylan-animation";
		artwork.innerHTML = `
			<div class="dylan-stage">
				<div class="dylan-cereal" aria-hidden="true">
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
					<div class="dylan-sprite dylan-cereal-ring"></div>
				</div>
				<div class="dylan-cereal-box" aria-hidden="true"></div>
				<div class="dylan-actors" aria-hidden="true">
					<div class="dylan-cable"></div>
					<div class="dylan-shadow"></div>
					<div class="dylan-zeke">
						<div class="dylan-sprite dylan-zeke-rest"></div>
						<div class="dylan-sprite dylan-zeke-run"></div>
						<div class="dylan-sprite dylan-zeke-eat"></div>
					</div>
					<div class="dylan-worker">
						<div class="dylan-sprite dylan-operate-pose"></div>
						<div class="dylan-sprite dylan-walk-pose"></div>
					</div>
					<div class="dylan-flowers">
						<div class="dylan-sling"></div>
						<div class="dylan-sprite dylan-bouquet"></div>
						<div class="dylan-sprite dylan-carry-pose"></div>
					</div>
					<div class="dylan-person">
						<div class="dylan-sprite dylan-lift-pose"></div>
						<div class="dylan-sprite dylan-reach-pose"></div>
					</div>
					<div class="dylan-balloon">
						<div class="dylan-sprite dylan-balloon-art"></div>
						<div class="dylan-string"></div>
					</div>
					<div class="dylan-sprite dylan-kiss-pose"></div>
				</div>
				<button class="dylan-zeke-trigger" type="button" aria-label="Play Dylan’s animation with Zeke"></button>
			</div>`;
		const stage = artwork.firstElementChild;
		const actors = stage.querySelector(".dylan-actors");
		const trigger = stage.querySelector(".dylan-zeke-trigger");
		const finishPlayback = (event) => {
			if (event.target === actors) artwork.classList.remove("is-playing");
		};
		trigger.addEventListener("click", () => artwork.classList.add("is-playing"));
		actors.addEventListener("animationend", finishPlayback);
		actors.addEventListener("animationcancel", finishPlayback);

		const assetDirectory = new URL("assets/profiles/", document.baseURI);
		const scene = new Image();
		scene.alt = "";
		scene.src = new URL("dylan-landing-scene.png", assetDirectory).href;
		stage.prepend(scene);
		const spriteLoads = [
			["--dylan-sprites", "dylan-animation-sprites.png"],
			["--dylan-people", "dylan-landing-poses.png"],
			["--dylan-dog", "dylan-zeke-poses.png"],
			["--dylan-box-image", "dylan-cereal-box.png"]
		].map(([property, filename]) => {
			const sprites = new Image();
			sprites.src = new URL(filename, assetDirectory).href;
			stage.style.setProperty(property, `url("${sprites.src}")`);
			return sprites.decode();
		});
		this.dylanAnimation = artwork;
		document.body.append(artwork);

		Promise.all([scene.decode(), ...spriteLoads]).then(() => {
			artwork.classList.add("is-ready");
		}).catch((error) => {
			artwork.remove();
			this.dylanAnimation = null;
			Log.warn("Could not load Dylan’s animated artwork", error);
		});
	}
});
