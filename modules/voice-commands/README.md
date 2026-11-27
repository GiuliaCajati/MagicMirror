# Voice commands

## Raspberry Pi setup

Run these commands from the MagicMirror checkout as the desktop user who runs the mirror.

```sh
git pull --ff-only origin main
sudo apt update
sudo apt install python3-venv curl unzip pipewire-bin
wpctl status
bash modules/voice-commands/setup.sh
```

Under **Sources** in `wpctl status`, look for the reSpeaker and the asterisk that marks the default input. To select the reSpeaker, run `wpctl set-default SOURCE_ID` with its numeric ID. The listener uses the desktop user's default input. If `parec` is installed, the listener connects through the PulseAudio interface provided by PipeWire. Otherwise it uses `pw-record`. Restart MagicMirror after changing the input.

If you switch back to an EMEET M0 Plus over Bluetooth, select its Hands-Free or Headset profile if the microphone is missing from the input list.

This checkout already enables `voice-commands`, `workout`, and `calendar-panel` in `config/config.js`. If you use a separate config, include `{ module: "voice-commands" }` once and keep your existing workout and calendar modules. After setup, restart MagicMirror using your usual launcher. To start it from the Pi's desktop terminal, run `npm start`. The workout button shows the wake phrase once the listener receives microphone audio.

Run the setup script again if you already had voice commands installed. It reuses the small command model and downloads the 128 MB English dictation model used for titles and flexible phrasing.

## What to say

Say **Hey Magic** followed by the command in the same breath. You can also say **Hey Magic**, pause briefly, then finish the command within seven seconds. Pause at the end so the recognizer can detect the end of the utterance. **Hey Mirror** still works. The existing open and close commands for the calendar and workout also work on their own.

| Say after “Hey Magic”                         | What happens                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Open calendar / close calendar                | Opens or closes the calendar panel                                                         |
| Start my workout / stop workout               | Opens or closes the default workout                                                        |
| Start video                                   | Plays the current workout or opens the default workout                                     |
| Pause video / pause my workout                | Pauses the workout player, including on a repeated pause                                   |
| Resume my workout / keep playing              | Resumes the workout player                                                                 |
| Volume up / volume down                       | Adjusts the workout player's volume by 10 percentage points. Volume up also unmutes it.    |
| Go back 30 seconds / skip ahead 30 seconds    | Seeks in the current workout video                                                         |
| Play my smile                                 | Opens the existing `:)` workout                                                            |
| Open YouTube / close YouTube                  | Opens or closes the mirror's public YouTube window in Chromium                             |
| Search for beginner Pilates                   | Searches in the mirror's open YouTube tab                                                  |
| Search YouTube for 20-minute beginner Pilates | Searches YouTube for the full dictated request                                             |
| Play the first one / play number two          | Plays the corresponding result shown on the mirror when YouTube Data API search is enabled |
| Restart / restart the mirror                  | Restarts MagicMirror when launched through Electron or PM2                                 |
| Reboot                                        | Restarts the entire Pi                                                                     |

Voice playback controls apply to the mirror's embedded YouTube workout player. Videos you open from the YouTube website in the desktop browser use that browser's controls.

The workout panel's **Open YouTube** button uses the same window as the voice command. The Pi must have `chromium` or `chromium-browser` installed. Chromium opens public YouTube in an incognito window with its own data directory at `~/.config/magicmirror-public-youtube`. Keep this window signed out. Use your usual browser for signed-in viewing.

With YouTube open, say **“Hey Magic, search for”** and then say the title on its own within seven seconds. You can also say the whole request together. Rerun `bash modules/voice-commands/setup.sh` and restart MagicMirror to apply the shorter recognition delay.

After the wake phrase, a small panel on the mirror shows live words as they are recognized. The final transcript appears under **Heard** and clears after five seconds. If Chromium is in front, the public YouTube tab shows the listening status. The submitted search appears in YouTube’s own search box.

Restart and reboot use the local recognizer. Reboot uses the Linux desktop user's existing permission to restart the Pi. MagicMirror returns after a reboot when its launcher is configured to start automatically.

The existing `url` and `smileUrl` settings supply the default and smile workouts. To add spoken names, add a `savedWorkouts` object to the workout module's config. Set each property to an existing YouTube video or playlist URL. For example, setting a property named `morning Pilates` makes it available with “Hey Magic, play my morning Pilates.”

## Optional YouTube and Ollama settings

Opening YouTube, searching in the Pi's browser, and playing public embeddable workout videos require no API key. For a numbered list of up to three titles on the mirror, enable [YouTube Data API v3](https://developers.google.com/youtube/data/guides/authentication) in a Google Cloud project and create an API key under **APIs & Services → Credentials**. Set `MM_YOUTUBE_API_KEY` in the file below. The mirror uses the key to look up public titles. YouTube applies its usual sign-in requirements to individual videos. If the API call fails or returns no playable results, the mirror opens the browser results page.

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

For Ollama, use Dylan's reachable LAN address and the name shown by `ollama list` on his PC. Try “Hey Magic, put my exercise video on hold” while a workout plays. Only wake-addressed requests that the local matcher cannot handle go to Ollama. The Pi sends the transcript and a list of supported intents, with no audio, calendar data, or request history. Common commands keep working when the PC is asleep.

After setup, try pausing twice, resuming, and seeking in both directions with the mirror focused. Then try the sample YouTube search and test the local playback commands with Dylan's PC asleep.
