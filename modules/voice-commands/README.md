# Voice commands

On the Raspberry Pi, run these from the MagicMirror checkout as the user who runs the mirror.

```sh
bash modules/voice-commands/setup.sh
```

If dependencies are missing, install `python3-venv`, `curl`, and `unzip`. The Pi can capture audio with `pw-record` from `pipewire-bin` or `parec` from `pulseaudio-utils`.

Restart MagicMirror. This checkout enables `voice-commands` in `config/config.js`. If your Pi uses a separate configuration, add `{ module: "voice-commands" }` to its `modules` array.

| Say                                   | Action                    |
| ------------------------------------- | ------------------------- |
| Open calendar, or show my calendar    | Opens the calendar        |
| Close calendar, or hide the calendar  | Returns from the calendar |
| Start my workout, or play the workout | Opens the workout video   |
| Close the workout, or stop workout    | Returns from the workout  |

You can start with “Hey mirror” or say the command on its own. The matcher accepts small changes to “calendar” and “workout,” such as “calender,” “colander,” or “work out.” Pause briefly after a command so the recognizer can detect the end of the phrase. Audio is processed locally.

When you swap microphones, select the new default input in the Pi's sound settings if needed and restart the mirror if the old input is still in use. For an EMEET M0 Plus connected over Bluetooth, select its Hands-Free or Headset profile if the microphone is missing from the input list. `wpctl status` or `pactl get-default-source` shows the selected input. The mirror uses the desktop user's audio session.
