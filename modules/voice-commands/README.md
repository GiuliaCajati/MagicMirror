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

### Hearing the wake phrase across the room

The existing Vosk decoders can corroborate the exact wake phrase when one of them is unsure about a word. Check `wpctl status` on the Pi and confirm the reSpeaker is the default **source**. Use the on-screen transcript to test from where you stand.

If the reSpeaker records your voice quietly, set `export MM_VOICE_GAIN=2` in the Pi's `~/.config/magicmirror/voice.env`, source the file in your launcher, and restart MagicMirror. Gain is a multiplier from 1 to 8. Start at 2 and lower it if background sound becomes a problem. A value of 1 uses the incoming level directly. [WirePlumber input controls](https://pipewire.pages.freedesktop.org/wireplumber/man/wpctl.html)

## What to say

Say **Hey Magic** followed by the command in the same breath. You can also say **Hey Magic**, pause briefly, then finish the command within seven seconds. Pause at the end so the recognizer can detect the end of the utterance. **Hey Mirror** still works. The existing open and close commands for the calendar and workout also work on their own.

| Say after “Hey Magic”                                | What happens                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Open calendar / close calendar                       | Opens or closes the calendar panel                                                         |
| Start my workout / stop workout                      | Opens or closes the default workout                                                        |
| Start video                                          | Plays the current workout or opens the default workout                                     |
| Pause video / pause my workout                       | Pauses the workout player, including on a repeated pause                                   |
| Resume my workout / keep playing                     | Resumes the workout player                                                                 |
| Volume up / volume down                              | Adjusts the workout player's volume by 10 percentage points. Volume up also unmutes it.    |
| Go back 30 seconds / skip ahead 30 seconds           | Seeks in the current workout video                                                         |
| Play my smile                                        | Opens the existing `:)` workout                                                            |
| Open Google                                          | Opens Google in the mirror's browser                                                       |
| Google the weather tomorrow / look up New York pizza | Searches Google                                                                            |
| Open ChatGPT                                         | Opens ChatGPT in the mirror's browser                                                      |
| Open YouTube / close YouTube                         | Opens or closes public YouTube in the bottom workout section                               |
| Play                                                 | Resumes a video in the bottom section or opens YouTube there                               |
| Play beginner Pilates on YouTube                     | Shows YouTube results for the requested title in the bottom section                        |
| Search for beginner Pilates                          | Searches Google when Google is active and YouTube otherwise                                |
| Type explain how a solar eclipse works               | Enters the words in the open mirror browser's text field                                   |
| Back to the mirror                                   | Closes public YouTube and the mirror's browser                                             |
| Close all open windows / close everything            | Closes the mirror's browser, YouTube, workout, and calendar panels                         |
| Search YouTube for 20-minute beginner Pilates        | Shows YouTube results for the full dictated request in the bottom section                  |
| Show YouTube results for beginner Pilates            | Shows numbered titles on the mirror when a YouTube API key is configured                   |
| Play the first one / play number two                 | Plays the corresponding result shown on the mirror when YouTube Data API search is enabled |
| Phone a friend                                       | Listens for one question and then reads and displays a short Ollama answer                 |
| Restart / restart the mirror                         | Restarts MagicMirror when launched through Electron or PM2                                 |
| Reboot                                               | Restarts the entire Pi                                                                     |

The bottom workout section holds saved workouts, public YouTube pages, and videos you open from YouTube search. The workout panel's **Open YouTube** button and voice command use the same signed-out session in the MagicMirror desktop app. Pause, resume, seek, and volume adjust the video in that section.

Google and ChatGPT use the dedicated Chromium window. When MagicMirror runs in server-only mode, public YouTube also uses that window. The window needs `chromium` or `chromium-browser` and uses an incognito session with its own data directory at `~/.config/magicmirror-public-youtube`. ChatGPT sign-in depends on your region and network. **Phone a friend** uses the mirror's local Ollama setup. [ChatGPT sign-in help](https://help.openai.com/en/articles/9125172-the-chatgpt-home-page)

Say **“Hey Magic, search for”** and then say the topic on its own within seven seconds. You can also say the whole request together. The short phrase searches Google when its tab is active and opens YouTube results otherwise. Say **“Google”** followed by a topic to choose Google directly. Rerun `bash modules/voice-commands/setup.sh` and restart MagicMirror to apply the shorter recognition delay if you are upgrading an older installation.

Open Google, ChatGPT, or YouTube, then say **“Hey Magic, type”** followed by your words. You can also wait for **Say what to type** and speak within seven seconds. The command inserts the recognized text at the cursor or in the page's main search or chat box. For another site in the same mirror tab, focus its text field first. Dictating leaves the text ready for you to review and send.

After the wake phrase, a small panel on the mirror shows live words as they are recognized. The final transcript appears under **Heard** and clears after five seconds. The submitted search appears in YouTube’s own search box.

Restart and reboot use the local recognizer. Reboot uses the Linux desktop user's existing permission to restart the Pi. MagicMirror returns after a reboot when its launcher is configured to start automatically.

The existing `url` and `smileUrl` settings supply the default and smile workouts. To add spoken names, add a `savedWorkouts` object to the workout module's config. Set each property to an existing YouTube video or playlist URL. For example, setting a property named `morning Pilates` makes it available with “Hey Magic, play my morning Pilates.”

## Optional YouTube and Ollama settings

### Phone a friend

On the Pi, from the MagicMirror checkout, install local speech playback and run the setup prompt as the desktop user.

```sh
sudo apt install espeak-ng
node --run assistant:setup
```

Enter Dylan's PC hostname or LAN IP. A bare address uses port `11434`. A full URL can specify another port. The Pi checks `/api/tags`, lists the downloaded local models, and saves your selection in `~/.config/magicmirror/assistant.json`. If setup cannot reach Ollama, check that the PC is awake, Ollama is listening on the LAN interface, and Windows Firewall allows the Pi to connect. [Ollama’s Windows and network setup](https://docs.ollama.com/faq#how-do-i-configure-ollama-server)

Say **“Hey Magic, phone a friend”**, wait for **Listening…**, and ask one question in your normal voice. The Pi sends the question text to Dylan’s Ollama and displays the short answer while eSpeak NG speaks it through the Pi's audio output. The microphone listener discards input while speaking and resumes automatically. If the PC is asleep or Ollama times out, the mirror shows a short message and returns to normal commands.

Turn the provider off at any time with `node --run assistant:setup -- --disable`. Run setup again to enable it. This also disables the older optional flexible-command fallback.

### Optional numbered YouTube results

Opening YouTube, searching, and playing public embeddable workout videos require no API key. For a numbered list of up to three titles on the mirror, enable [YouTube Data API v3](https://developers.google.com/youtube/data/guides/authentication) in a Google Cloud project and create an API key under **APIs & Services → Credentials**. Set `MM_YOUTUBE_API_KEY` in the file below and say **“Hey Magic, show YouTube results for beginner Pilates.”** If the API call fails or returns no playable results, the mirror opens YouTube’s results page.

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
