# Voice commands

## Raspberry Pi setup

Run these commands from the MagicMirror checkout as the desktop user who runs the mirror.

```sh
git pull --ff-only origin main
sudo apt update
sudo apt install python3-venv curl unzip pipewire-bin espeak-ng
if ! command -v chromium >/dev/null && ! command -v chromium-browser >/dev/null; then
  sudo apt install chromium
fi
wpctl status
bash modules/voice-commands/setup.sh
```

Under **Sources** in `wpctl status`, look for the reSpeaker and the asterisk that marks the default input. To select the reSpeaker, run `wpctl set-default SOURCE_ID` with its numeric ID. The listener uses the desktop user's default input. If `parec` is installed, the listener connects through the PulseAudio interface provided by PipeWire. Otherwise it uses `pw-record`. Restart MagicMirror after changing the input.

If you switch back to an EMEET M0 Plus over Bluetooth, select its Hands-Free or Headset profile if the microphone is missing from the input list.

This checkout already enables `voice-commands`, `workout`, and `calendar-panel` in `config/config.js`. If you use a separate config, include `{ module: "voice-commands" }` once and keep your existing workout and calendar modules. After setup, restart MagicMirror using your usual launcher. To start it from the Pi's desktop terminal, run `npm start`. The workout button shows the wake phrase once the listener receives microphone audio.

Run the setup script again if you already had voice commands installed. It reuses the small command model and downloads the 128 MB English dictation model used for titles and flexible phrasing.

### A more natural voice

On a 64-bit Pi, install Piper from the MagicMirror checkout as the desktop user.

```sh
bash modules/voice-commands/setup.sh --piper
```

Restart MagicMirror and say **Hey Magic, help**. Piper uses the Lessac English voice and plays through the default PipeWire output. The Pi generates replies offline and falls back to eSpeak NG if Piper is unavailable. [Piper voice samples](https://rhasspy.github.io/piper-samples/)

### Hearing the wake phrase across the room

From where you normally stand, say **Hey Magic** by itself and look for **Say a command** before giving a command. The existing local Vosk decoders can confirm the wake phrase when they agree on the wake words and their timing. Check `wpctl status` on the Pi to confirm the reSpeaker is the default **source**.

If the reSpeaker records your voice quietly, set `export MM_VOICE_GAIN=2` in the Pi's `~/.config/magicmirror/voice.env`, source the file in your launcher, and restart MagicMirror. Gain is a multiplier from 1 to 8. Start at 2 and lower it if background sound becomes a problem. A value of 1 uses the incoming level directly. [WirePlumber input controls](https://pipewire.pages.freedesktop.org/wireplumber/man/wpctl.html)

### Trace a missed or slow command

Stop the existing MagicMirror instance. On the Pi desktop, start one mirror instance with live voice timings.

```sh
cd ~/MagicMirror && bash -c '
  if [ -r "$HOME/.config/magicmirror/voice.env" ]; then . "$HOME/.config/magicmirror/voice.env"; fi
  MM_VOICE_TIMING=1 npm start
' 2>&1 | grep --line-buffered 'Voice timing'
```

Alternate **Hey Magic, open calendar** and **Hey Magic, close calendar**. Recognition lines show whether the wake or follow-up was accepted and which decoder handled it. The match and calendar lines show local routing, the Chromium close wait, and the panel notification. Reply lines separate silent synthesis from playback and microphone resume. The five-second capture report compares `decode_ms` with unmuted `audio_ms`. `late_chunks` counts decode work above the frame budget, and `pipe_ms_at_least` measures queued audio visible in the recorder pipe. Timing output excludes speech text and audio. Press **Ctrl+C** and start your usual launcher when you finish the test.

### HDMI standby and wake

MagicMirror puts the HDMI display into Wayland standby after five minutes of inactivity. **Hey Magic** wakes it, and a command in the same sentence still runs. The idle timer waits while a workout, video, or browser call is active. Dot call detection uses the state of local Chromium microphone or camera streams reported by PipeWire. The monitor reads stream metadata. [Wayland output power](https://manpages.debian.org/trixie/wlopm/wlopm.1.en.html) · [PipeWire state](https://docs.pipewire.org/page_man_pw-dump_1.html)

The `voice-commands` module’s `displayRotation` setting in `config/config.js` applies the mirror’s 90° rotation to `HDMI-A-1` when MagicMirror starts and after it wakes the display. The labwc autostart command still sets the desktop orientation at login.

Run this on the Pi as the mirror user with its Wayland desktop running.

```sh
cd ~/MagicMirror
git pull --ff-only origin main
sudo apt-get --error-on=any update
sudo apt-get --no-remove install wlopm wlr-randr pipewire-bin
wlopm
pw-dump >/dev/null
sudo raspi-config nonint get_blanking
pgrep -a -x swayidle
systemctl --user list-timers --all --no-pager
grep -HnE 'swayidle|wlopm|dpms_timeout' "$HOME/.config/labwc/autostart" /etc/xdg/labwc/autostart "$HOME/.config/wayfire.ini" 2>/dev/null
```

If `get_blanking` reports `0` and `pgrep` shows Raspberry Pi OS’s stock `swayidle` display timeout, run `sudo raspi-config nonint do_blanking 1` and log out and back into the Pi desktop before testing. If you have a custom idle service, remove its display timeout from that service and keep any unrelated actions. With multiple HDMI outputs, set `MM_DISPLAY_OUTPUT` to the mirror’s exact output name from `wlopm`. [Raspberry Pi screen blanking](https://www.raspberrypi.com/documentation/computers/configuration.html#configure-screen-blanking) · [Trixie blanking settings](https://github.com/RPi-Distro/raspi-config/blob/trixie/raspi-config#L3038-L3142)

Stop the current MagicMirror instance. From a Pi desktop terminal, launch a 10-second test with your existing voice settings.

```sh
cd ~/MagicMirror
if [ -r "$HOME/.config/magicmirror/voice.env" ]; then
  . "$HOME/.config/magicmirror/voice.env"
fi
MM_DISPLAY_IDLE_SECONDS=10 npm start
```

Wait ten seconds with the mirror idle, then say **Hey Magic, open calendar** in one sentence. The display should wake with the calendar open. Repeat with an idle YouTube tab, a playing video, a paused workout in progress, and an active Dot call. Verify that portrait orientation and HDMI audio return after waking. Press **Ctrl+C** in the test terminal, then start the usual launcher for the default 300 seconds. Set `MM_DISPLAY_IDLE_SECONDS=0` in the launcher environment to disable MagicMirror’s standby.

From the MagicMirror checkout, `node -e 'require("./modules/voice-commands/display-call").readBrowserCall(process.env).then(console.log)'` reports whether PipeWire sees an active Chromium or Dot capture stream. It should print `true` during the call and `false` after the call ends.

For optional motion wake, set `MM_DISPLAY_MOTION_CAMERA=rpicam` in the launcher environment for a CSI camera. Check that `rpicam-vid` is installed. For a USB camera, install `ffmpeg` and set `MM_DISPLAY_MOTION_CAMERA=/dev/video0` or use its stable path under `/dev/v4l/by-id/`. The camera runs only in standby and processes low-resolution frames in memory. Wait four seconds after standby before testing a walk-up so the camera can adjust to the light change. [Raspberry Pi camera tools](https://www.raspberrypi.com/documentation/accessories/camera-software.html#rpicam-vid) · [FFmpeg video capture](https://ffmpeg.org/ffmpeg-devices.html#video4linux2_002c-v4l2)

## Hands-free use

Say **Hey Magic** or **Hey Mirror**, then speak a command. **Help** or **What can I say?** gives up to three examples for the screen you’re using. Say **More** for the next examples. When **Listening…** appears after a reply, say the next command or answer without another wake phrase. **Repeat that**, **Try again**, and **Cancel** work during a prompt. After about 20 seconds of silence, use the wake phrase again.

Say **Open Google**, then **Type YouTube** and **Search**. To replace the text before searching, say **I meant [query]**. **Google [topic]** searches directly. In the results, say **Scroll down**, **Search for [topic]**, or **Try that on YouTube** to reuse the query in the bottom panel. From YouTube, **Try that on Google** sends the query the other way. **Open ChatGPT** opens the dedicated public browser, and **Type [words]** enters text into the focused field for review.

Say **Open YouTube** and answer **What should I search for?** with a title or topic. The desktop app opens YouTube in the bottom workout panel and numbers the videos you can see. Say **Scroll down**, **Scroll up**, **Play one on YouTube**, **Play number two**, or a distinctive part of a visible title. After scrolling, use the numbers now on screen. In playback, say **Pause**, **Resume**, **Back to results**, or **Close YouTube**. **Back to mirror** closes the managed browser and mirror panels. A server-only installation uses the dedicated Chromium window.

During a YouTube ad, say **Hey Magic, skip ad**. If the mirror is already listening, say **Skip ad**. The mirror waits briefly for YouTube’s Skip button and uses it when it becomes available. [YouTube ad formats](https://support.google.com/youtube/answer/2467968)

During playback, say **Full screen** to fill the mirror with the video. Say **Exit full screen** to return to the bottom panel. Say **Scroll the sidebar down** or **Scroll the sidebar up** to browse YouTube’s recommended videos. In a narrow panel, YouTube may put the recommendations below the player.

Say **Volume up**, **Make it quieter**, **Set the volume to fifty percent**, **Mute**, or **Unmute** for the active YouTube video or saved workout. The mirror reads back the verified player volume. Say **Speaker volume up** or **Speaker volume down** to adjust the Pi’s default audio output by five percentage points. [WirePlumber output controls](https://pipewire.pages.freedesktop.org/wireplumber/man/wpctl.html)

The workout button still opens the saved workout and its bottom-panel YouTube button. The workout module’s `url`, `smileUrl`, and optional `savedWorkouts` are still used by **Start my workout** and **Play my [name]**. Say **Set a 90-second rest timer** to show a countdown and hear a chime at the end. **How much time is left?** and **Cancel timer** work while the timer is running.

On Giulia’s profile, use **Start Workout Timer** or say **Hey Magic, start workout timer**. The top card shows the remaining round and workout time. It chimes at each 45-second boundary and finishes after the final 30-second round, for a total of eight minutes. Use the stop button or say **Stop workout timer** to end it early.

Say **Day view** or **Week view** to open today or this week. You can also say **Show next week**, **Day view for December third**, or **Show the week of December third**. **Open calendar**, **What’s next?**, and **What’s on Friday?** still work. After an answer, you can say just the next date you want to check. The calendar reads from the existing feed.

Say **Hey Magic, switch to Home** for the plain dashboard. Say **Hey Magic, switch to Giulia**, **Hey Magic, switch to Dylan**, or **Hey Magic, switch to Dylan’s profile** to choose a profile with artwork. The profile picker at the bottom of the dashboard makes the same change. The mirror remembers the selected profile.

**How’s the weather?**, **What’s the high today?**, and **Will it rain today?** use the mirror’s weather data. After a weather answer, **What about tomorrow?** keeps the same subject.

You can say **Restart the mirror** when using Electron or PM2, and **Reboot** still uses the Pi desktop user’s existing system permissions.

## Enable Google Calendar edits

Choose the Google account and the target calendar. In Google Calendar settings, copy the exact **Calendar ID** from **Integrate calendar**. Use `owned` when signing in as the calendar owner, or `shared` when signing in as an invited editor. The mirror requests the corresponding event-editing permission and verifies the signed-in account and access to the chosen calendar. [Google Calendar OAuth scopes](https://developers.google.com/workspace/calendar/api/auth)

In the **MagicMirror** Google Cloud project, enable the Google Calendar API and use a **Desktop app** OAuth client from **Google Auth Platform → Clients**. Reuse an existing Desktop client's downloaded JSON. Google authorizations for External apps in Testing expire after seven days. Check the project's **Audience** setting if the mirror needs ongoing offline access. [Desktop app OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [OAuth audience settings](https://support.google.com/cloud/answer/15549945)

**Mac**

```sh
ssh pi-user@pi-host 'umask 077; dir="$HOME/.config/magicmirror/google"; install -d -m 700 "$dir" && (set -C; cat > "$dir/credentials.json")' < "$HOME/Downloads/client_secret_YOUR_FILE.json"
```

Use your Pi's SSH destination and the actual downloaded filename. The command creates the credentials file privately and leaves any existing file in place. The credentials and the refresh token both belong in `~/.config/magicmirror/google/` on the Pi.

**Pi**

```sh
cd ~/MagicMirror
git pull --ff-only origin main
node --run calendar:authorize
node --run calendar:check
```

Run the commands as the Pi desktop user while the desktop is running. You can use its terminal or an SSH session for the same user. Enter the **MagicMirror** project ID and the exact Google account and calendar you selected. Chromium opens a private window on the Pi screen for Google consent. Keep it open until it reports the authorization result. The command stores the refresh token in `~/.config/magicmirror/google/token.json`. The check verifies write access without changing events. Restart MagicMirror using your usual launcher after the check passes.

Say **Hey Magic, add spin class on December third at six PM**, or start with **Add an event** and answer the prompts. You can give a weekday, a date like **December third** or **twelve slash three**, or a relative date like **tomorrow**. Include a year when you need a specific one. The mirror uses New York time and reads back the proposed change for confirmation. **Move tomorrow’s spin class to eight PM** preserves the duration and updates only the selected occurrence of a recurring event. After Google saves a change, the mirror reports success and refetches the configured feeds. Google may take time to publish that change to the displayed calendar feed. [Google Calendar recurring instances](https://developers.google.com/workspace/calendar/api/guides/recurringevents)

## Optional assistant and YouTube API search

### Phone a friend

On the Pi, from the MagicMirror checkout, install local speech playback and run the setup prompt as the desktop user.

```sh
sudo apt install espeak-ng
node --run assistant:setup
```

Enter Dylan's PC hostname or LAN IP. A bare address uses port `11434`. A full URL can specify another port. The Pi checks `/api/tags`, lists the downloaded local models, and saves your selection in `~/.config/magicmirror/assistant.json`. If setup cannot reach Ollama, check that the PC is awake, Ollama is listening on the LAN interface, and Windows Firewall allows the Pi to connect. [Ollama’s Windows and network setup](https://docs.ollama.com/faq#how-do-i-configure-ollama-server)

Say **“Hey Magic, phone a friend”**, wait for **Listening…**, and ask one question in your normal voice. The Pi sends the question text to Dylan’s Ollama, then displays the short answer and reads it aloud with the mirror’s voice. The microphone listener discards input while speaking and resumes automatically. If the PC is asleep or Ollama times out, the mirror shows a short message and returns to normal commands.

Turn the provider off at any time with `node --run assistant:setup -- --disable`. Run setup again to enable it. This also disables the older optional flexible-command fallback.

### Optional numbered YouTube results

The regular YouTube voice flow uses YouTube’s public page. For a numbered list of up to three titles on the mirror, enable [YouTube Data API v3](https://developers.google.com/youtube/data/guides/authentication) in a Google Cloud project and create an API key under **APIs & Services → Credentials**. Set `MM_YOUTUBE_API_KEY` in the file below and say **“Hey Magic, show YouTube results for beginner Pilates.”** If the API call fails or returns no playable results, the mirror opens YouTube’s public search results.

Keep optional settings outside the checkout. Create a private environment file as the mirror user.

```sh
mkdir -p "$HOME/.config/magicmirror"
touch "$HOME/.config/magicmirror/voice.env"
chmod 600 "$HOME/.config/magicmirror/voice.env"
nano "$HOME/.config/magicmirror/voice.env"
```

Add only the settings you use. Replace the example host, model, and key with your own values.

```sh
export MM_OLLAMA_URL='http://dylan-pc.local:11434'
export MM_OLLAMA_MODEL='your-installed-model'
export MM_YOUTUBE_API_KEY='your-youtube-data-api-key'
```

Start MagicMirror with the environment loaded.

```sh
. "$HOME/.config/magicmirror/voice.env"
npm start
```

If MagicMirror starts automatically, source the file in its existing launch script before it starts MagicMirror. Restart through that launcher after changing the file.

The legacy `MM_OLLAMA_URL` and `MM_OLLAMA_MODEL` settings are optional for flexible phrasing such as “Hey Magic, put my exercise video on hold.” The fallback handles wake-addressed requests outside the local command list. It sends the transcript and supported intents to Ollama. “Phone a friend” uses the model chosen by the setup prompt. Calendar, workout, and browser YouTube commands remain local and work when the PC is asleep.

After setup, try pausing twice, resuming, and seeking in both directions with the mirror focused. Then try the sample YouTube search and test the local playback commands with Dylan's PC asleep.
