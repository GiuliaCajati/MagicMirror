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

The existing Vosk decoders can corroborate the exact wake phrase when one of them is unsure about a word. Check `wpctl status` on the Pi and confirm the reSpeaker is the default **source**. Use the on-screen transcript to test from where you stand.

If the reSpeaker records your voice quietly, set `export MM_VOICE_GAIN=2` in the Pi's `~/.config/magicmirror/voice.env`, source the file in your launcher, and restart MagicMirror. Gain is a multiplier from 1 to 8. Start at 2 and lower it if background sound becomes a problem. A value of 1 uses the incoming level directly. [WirePlumber input controls](https://pipewire.pages.freedesktop.org/wireplumber/man/wpctl.html)

## Hands-free use

Say **Hey Magic** or **Hey Mirror**, then speak a command. **Help** or **What can I say?** gives up to three examples for the screen you’re using. Say **More** for the next examples. When **Listening…** appears after a reply, say the next command or answer without another wake phrase. **Repeat that**, **Try again**, and **Cancel** work during a prompt. After about 20 seconds of silence, use the wake phrase again.

Say **Open Google**, then **Type YouTube** and **Search**. To replace the text before searching, say **I meant [query]**. **Google [topic]** searches directly. In the results, say **Scroll down**, **Search for [topic]**, or **Try that on YouTube** to reuse the query in the bottom panel. From YouTube, **Try that on Google** sends the query the other way. **Open ChatGPT** opens the dedicated public browser, and **Type [words]** enters text into the focused field for review.

Say **Open YouTube** and answer **What should I search for?** with a title or topic. The desktop app opens YouTube in the bottom workout panel and numbers the videos you can see. Say **Scroll down**, **Scroll up**, **Play one on YouTube**, **Play number two**, or a distinctive part of a visible title. After scrolling, use the numbers now on screen. In playback, say **Pause**, **Resume**, **Back to results**, or **Close YouTube**. **Back to mirror** closes the managed browser and mirror panels. A server-only installation uses the dedicated Chromium window.

During a YouTube ad, say **Hey Magic, skip ad**. If the mirror is already listening, say **Skip ad**. The mirror waits briefly for YouTube’s Skip button and uses it when it becomes available. [YouTube ad formats](https://support.google.com/youtube/answer/2467968)

During playback, say **Full screen** to fill the mirror with the video. Say **Exit full screen** to return to the bottom panel. Say **Scroll the sidebar down** or **Scroll the sidebar up** to browse YouTube’s recommended videos. In a narrow panel, YouTube may put the recommendations below the player.

Say **Volume up**, **Make it quieter**, **Set the volume to fifty percent**, **Mute**, or **Unmute** for the active YouTube video or saved workout. The mirror reads back the verified player volume. Say **Speaker volume up** or **Speaker volume down** to adjust the Pi’s default audio output by five percentage points. [WirePlumber output controls](https://pipewire.pages.freedesktop.org/wireplumber/man/wpctl.html)

The workout button still opens the saved workout and its bottom-panel YouTube button. The workout module’s `url`, `smileUrl`, and optional `savedWorkouts` are still used by **Start my workout** and **Play my [name]**. Say **Set a 90-second rest timer** to show a countdown and hear a chime at the end. **How much time is left?** and **Cancel timer** work while the timer is running.

Say **Open calendar**, then **What’s next?**, **What’s on today?**, or **What’s on Friday?** After an answer, you can say just the next day you want to check. The calendar reads from the existing feed. **How’s the weather?**, **What’s the high today?**, and **Will it rain today?** use the mirror’s weather data. After a weather answer, **What about tomorrow?** keeps the same subject.

You can say **Restart the mirror** when using Electron or PM2, and **Reboot** still uses the Pi desktop user’s existing system permissions.

## Enable Google Calendar edits

1. In Google Cloud, enable the Google Calendar API in the project containing your service account. Create a JSON key for the service account. Keep the key outside the MagicMirror checkout. [Google’s service account key setup](https://docs.cloud.google.com/iam/docs/keys-create-delete)
2. In Google Calendar settings, share the calendar already shown on the mirror with the service account’s email and grant **Make changes to events**. [Google Calendar sharing permissions](https://developers.google.com/workspace/calendar/api/concepts/sharing)
3. As the Pi’s desktop user, run the following from the MagicMirror checkout. Use the downloaded JSON file’s actual path in the `install` command. The check reports the calendar name and access Google granted without changing any events. Restart MagicMirror using your usual launcher after the check passes.

```sh
mkdir -p "$HOME/.config/magicmirror"
install -m 600 "$HOME/Downloads/calendar-service-account.json" "$HOME/.config/magicmirror/calendar-service-account.json"
node --run calendar:check
```

The mirror uses the calendar ID from its existing Google Calendar feed when there is exactly one. If you choose a different calendar or the check cannot identify one, copy the writable calendar’s **Calendar ID** from **Integrate calendar**. Add the following line to your existing `~/.config/magicmirror/voice.env` and source that file before running the check and in your Wayland launcher.

```sh
export MM_GOOGLE_CALENDAR_ID='paste-your-calendar-ID-here'
```

Say **Add spin class tomorrow at six** or **Remove spin class on Saturday**. The mirror asks for missing details, offers numbered matches when needed, and reads the selected calendar and event back for confirmation. New events last one hour and use the selected calendar’s time zone. For recurring events, the selected occurrence is removed. After Google confirms a change, MagicMirror refetches its existing ICS feeds. Google may take time to publish that change in the feed. [Google Calendar recurring instances](https://developers.google.com/workspace/calendar/api/guides/recurringevents)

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
