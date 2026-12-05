const workoutDuration = 8 * 60_000;
const workoutRoundDuration = 45_000;
const workoutRoundCount = Math.ceil(workoutDuration / workoutRoundDuration);
const workoutTimerDescription = "8 min · 45-second rounds";

window.WorkoutTimer = class WorkoutTimer {
	constructor ({ onActive, playRemoteChime }) {
		this.onActive = onActive;
		this.playRemoteChime = playRemoteChime;

		const card = document.createElement("section");
		card.className = "workout-timer-card";
		card.setAttribute("aria-label", "Workout timer");
		card.innerHTML = `
			<div class="workout-timer-display" hidden>
				<div class="workout-timer-countdown" role="timer" aria-label="Round time remaining"></div>
				<div class="workout-timer-details">
					<div class="workout-timer-round" aria-live="polite"></div>
					<div class="workout-timer-total" role="timer" aria-label="Total workout time remaining"></div>
				</div>
				<progress class="workout-timer-progress" max="1" value="0" aria-label="Round progress"></progress>
			</div>
			<button class="workout-timer-button" type="button">Start Workout Timer</button>
			<div class="workout-timer-caption" role="status">${workoutTimerDescription}</div>`;
		this.card = card;
		this.display = card.querySelector(".workout-timer-display");
		this.countdown = card.querySelector(".workout-timer-countdown");
		this.roundLabel = card.querySelector(".workout-timer-round");
		this.total = card.querySelector(".workout-timer-total");
		this.progress = card.querySelector("progress");
		this.button = card.querySelector("button");
		this.caption = card.querySelector(".workout-timer-caption");
		this.button.addEventListener("click", () => {
			if (this.startedAt !== undefined) {
				this.stop();
			} else {
				this.enableAudio();
				this.start();
			}
		});
		const weatherRegion = document.querySelector(".region.top.right");
		(weatherRegion ?? document.body).prepend(card);
	}

	static formatTime (milliseconds) {
		const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	}

	start () {
		if (this.startedAt !== undefined) return;
		this.startedAt = Date.now();
		this.display.hidden = false;
		this.caption.hidden = true;
		this.button.textContent = "Stop Workout Timer";
		this.onActive(true);
		this.tick();
		this.interval = window.setInterval(() => this.tick(), 250);
	}

	tick () {
		const elapsed = Math.max(0, Date.now() - this.startedAt);
		if (elapsed >= workoutDuration) {
			this.chime();
			this.stop(true);
			return;
		}

		const round = Math.floor(elapsed / workoutRoundDuration);
		const roundStart = round * workoutRoundDuration;
		const roundEnd = Math.min(roundStart + workoutRoundDuration, workoutDuration);
		if (round !== this.round) {
			if (this.round !== undefined) this.chime();
			this.round = round;
			this.roundLabel.textContent = `Round ${round + 1} of ${workoutRoundCount}`;
		}
		const countdown = WorkoutTimer.formatTime(roundEnd - elapsed);
		const total = `${WorkoutTimer.formatTime(workoutDuration - elapsed)} total left`;
		if (this.countdown.textContent !== countdown) this.countdown.textContent = countdown;
		if (this.total.textContent !== total) this.total.textContent = total;
		this.progress.value = (elapsed - roundStart) / (roundEnd - roundStart);
	}

	stop (completed = false) {
		if (this.startedAt === undefined) return;
		window.clearInterval(this.interval);
		this.startedAt = undefined;
		this.round = undefined;
		this.display.hidden = true;
		this.button.textContent = "Start Workout Timer";
		this.caption.textContent = completed ? "Workout complete!" : workoutTimerDescription;
		this.caption.hidden = false;
		this.onActive(false);
	}

	close () {
		this.stop();
		this.card.remove();
		this.audio?.close().catch(() => {});
	}

	enableAudio () {
		if (!window.AudioContext) return;
		this.audio ??= new window.AudioContext();
		this.audio.resume().catch(() => {});
	}

	chime () {
		if (this.playRemoteChime() || this.audio?.state !== "running") return;
		const audio = this.audio;
		const start = audio.currentTime;
		for (const [index, frequency] of [660, 880].entries()) {
			const at = start + index * 0.2;
			const tone = audio.createOscillator();
			const volume = audio.createGain();
			tone.frequency.value = frequency;
			volume.gain.setValueAtTime(0, at);
			volume.gain.linearRampToValueAtTime(0.16, at + 0.03);
			volume.gain.linearRampToValueAtTime(0, at + 0.19);
			tone.connect(volume).connect(audio.destination);
			tone.start(at);
			tone.stop(at + 0.2);
			tone.onended = () => volume.disconnect();
		}
	}
};
