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
		return ["home-profiles.css", "dylan-animation.css", "giulia-animation.css"];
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
		else if (notification === "CALENDAR_PANEL_OPEN" || notification === "WORKOUT_PANEL_OPEN") {
			this.dylanAnimation?.classList.remove("is-playing");
			this.giuliaAnimation?.classList.remove("is-playing");
		}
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
		if (this.activeProfile !== "giulia") this.giuliaAnimation?.classList.remove("is-playing");
		else if (!this.giuliaAnimation) this.prepareGiuliaAnimation();
		this.sendNotification("HOME_PROFILE_CHANGED", this.activeProfile);
	},

	prepareGiuliaAnimation () {
		const artwork = document.createElement("div");
		artwork.className = "giulia-animation";
		artwork.innerHTML = `
			<div class="giulia-sky" aria-hidden="true"></div>
			<div class="giulia-stage">
				<div class="giulia-voyage" data-artwork-timeline aria-hidden="true">
					<div class="giulia-wake"></div>
					<div class="giulia-rowboat">
						<div class="giulia-boat-passengers giulia-seated"></div>
						<div class="giulia-boat-rim"></div>
					</div>
					<div class="giulia-bubble"></div>
					<div class="giulia-bubble-pop"><span class="giulia-pop-ring"></span></div>
					<div class="giulia-drop giulia-drop-giulia"><div class="giulia-boat-passengers"></div></div>
					<div class="giulia-drop giulia-drop-dylan"><div class="giulia-boat-passengers"></div></div>
					<div class="giulia-drop giulia-drop-zeke"><div class="giulia-boat-passengers"></div></div>
				</div>
				<button class="giulia-bubble-trigger" type="button" aria-label="Pop Giulia’s bubble"></button>
			</div>`;

		const sky = artwork.querySelector(".giulia-sky");
		for (let index = 0; index < 54; index++) {
			const star = document.createElement("span");
			star.className = "giulia-star";
			star.style.left = `${3 + (index * 37) % 94}%`;
			star.style.setProperty("--giulia-star-y", `${4 + (index * 23) % 64}%`);
			star.style.setProperty("--giulia-twinkle-time", `${2.4 + (index % 7) * 0.35}s`);
			star.style.setProperty("--giulia-twinkle-delay", `${-0.43 * (index % 9)}s`);
			sky.append(star);
		}

		const pop = artwork.querySelector(".giulia-bubble-pop");
		for (let index = 0; index < 8; index++) {
			const spark = document.createElement("span");
			spark.className = "giulia-pop-spark";
			spark.style.setProperty("--giulia-ray", `${index / 8}turn`);
			pop.append(spark);
		}

		this.mountArtwork("giulia", artwork, "giulia-harbor-animation.png", [
			["--giulia-original", "camogli-harbor.png"],
			["--giulia-boat-image", "giulia-rowboat-van-gogh.png"],
			["--giulia-passenger-image", "giulia-boat-passengers-blond.png"]
		]);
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
				<div class="dylan-actors" data-artwork-timeline aria-hidden="true">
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
		this.mountArtwork("dylan", artwork, "dylan-landing-scene.png", [
			["--dylan-sprites", "dylan-animation-sprites.png"],
			["--dylan-people", "dylan-landing-poses.png"],
			["--dylan-dog", "dylan-zeke-poses.png"],
			["--dylan-box-image", "dylan-cereal-box.png"]
		]);
	},

	mountArtwork (profile, artwork, backdrop, layers) {
		const stage = artwork.querySelector(`.${profile}-stage`);
		const timeline = stage.querySelector("[data-artwork-timeline]");
		const finishPlayback = (event) => {
			if (event.target === timeline) artwork.classList.remove("is-playing");
		};
		stage.querySelector("button").addEventListener("click", () => artwork.classList.add("is-playing"));
		timeline.addEventListener("animationend", finishPlayback);
		timeline.addEventListener("animationcancel", finishPlayback);
		const assetDirectory = new URL("assets/profiles/", document.baseURI);
		const scene = new Image();
		scene.alt = "";
		scene.src = new URL(backdrop, assetDirectory).href;
		stage.prepend(scene);
		const spriteLoads = layers.map(([property, filename]) => {
			const sprites = new Image();
			sprites.src = new URL(filename, assetDirectory).href;
			stage.style.setProperty(property, `url("${sprites.src}")`);
			return sprites.decode();
		});
		const animation = `${profile}Animation`;
		this[animation] = artwork;
		document.body.append(artwork);

		Promise.all([scene.decode(), ...spriteLoads]).then(() => {
			artwork.classList.add("is-ready");
		}).catch((error) => {
			artwork.remove();
			this[animation] = null;
			Log.warn(`Could not load ${homeProfiles[profile]}’s animated artwork`, error);
		});
	}
});
