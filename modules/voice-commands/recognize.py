import json
import os
import select
import shutil
import signal
import subprocess
import sys
from array import array

from vosk import KaldiRecognizer, Model, SetLogLevel


SAMPLE_RATE = 16000
BYTES_PER_SECOND = SAMPLE_RATE * 2
CHUNK_BYTES = 3200  # 100 ms of 16-bit mono audio.
DEFAULT_MIC_GAIN = 1.0
MAX_PCM_SAMPLE = 32767
PREVIEW_INTERVAL = BYTES_PER_SECOND * 3 // 10
FOLLOWUP_SECONDS = 7
DIALOGUE_SECONDS = 20
ASSISTANT_SECONDS = 20


def stop_recording(_signal, _frame):
    raise SystemExit(0)


def read_microphone_gain():
    try:
        gain = float(os.getenv("MM_VOICE_GAIN", str(DEFAULT_MIC_GAIN)))
        if 1.0 <= gain <= 8.0:
            return gain
    except ValueError:
        pass
    print("MM_VOICE_GAIN must be between 1 and 8. Using a gain of 1.", file=sys.stderr)
    return DEFAULT_MIC_GAIN


def amplify_audio(audio, gain):
    if gain == 1.0 or len(audio) % 2:
        return audio
    samples = array("h", audio)
    peak = max(max(samples, default=0), -min(samples, default=0))
    if peak == 0 or peak >= MAX_PCM_SAMPLE:
        return audio

    # Leave loud frames unchanged or use less gain so quiet speech can be
    # boosted without introducing clipping at either end of the PCM range.
    safe_gain = min(gain, MAX_PCM_SAMPLE / peak)
    return array("h", (int(sample * safe_gain) for sample in samples)).tobytes()


def recorder_command():
    if shutil.which("parec"):
        return [
            "parec", "--raw", "--device=@DEFAULT_SOURCE@", "--format=s16le",
            f"--rate={SAMPLE_RATE}", "--channels=1", "--latency-msec=100",
            "--client-name=MagicMirror", "--stream-name=Voice commands",
        ]
    return [
        "pw-record", "--raw", f"--rate={SAMPLE_RATE}", "--channels=1", "--format=s16",
        "--media-role=Communication", '--properties={"node.name":"magicmirror-voice-commands"}', "-",
    ]


class CommandRecognizer:
    def __init__(self, model, dictation_model, grammar, wake_phrases):
        self.wake_phrases = set(wake_phrases)
        self.commands = KaldiRecognizer(model, SAMPLE_RATE, grammar)
        self.commands.SetWords(True)
        self.dictation = KaldiRecognizer(dictation_model, SAMPLE_RATE)
        self.dictation.SetWords(True)
        self.total_bytes = 0
        self.followup_until = 0
        self.dialogue_followup = False
        self.commands_only = False
        self.assistant_until = 0
        self.next_preview = 0
        self.last_preview = None

    def accept(self, chunk):
        self.total_bytes += len(chunk)
        if self.assistant_until and self.total_bytes > self.assistant_until:
            self.set_mode("R")
            return {"assistantTimedOut": True}
        if self.followup_until and self.total_bytes > self.followup_until:
            dialogue = self.dialogue_followup
            self.set_mode("R")
            return {"followupTimedOut": True, "dialogue": dialogue}
        self.commands.AcceptWaveform(chunk)
        # Use the open decoder's endpoint for both results. The command grammar
        # can otherwise see a pause in the middle of words outside its vocabulary.
        if not self.dictation.AcceptWaveform(chunk):
            return self.preview()

        self.last_preview = None
        result = json.loads(self.commands.Result())
        free = json.loads(self.dictation.Result())
        if self.assistant_until:
            question = free.get("text", "").strip()
            if question:
                self.assistant_until = 0
                return {"assistantQuestion": question}
            return None
        free_words = free.get("result", [])
        command_words = result.get("result", [])
        # The grammar can report a short onset noise before the wake phrase.
        if command_words and command_words[0]["word"] == "[unk]":
            first = command_words[0]
            if first["end"] - first["start"] <= 0.3:
                command_words = command_words[1:]

        free_wake = self.has_wake(free_words)
        command_wake = self.has_wake(command_words)
        if not (free_wake and command_wake) and self.corroborates_wake(free_words, command_words):
            free_wake = command_wake = True
        addressed = free_wake or command_wake
        if free_wake:
            request_words = free_words[2:]
        elif command_wake:
            wake_end = command_words[1]["end"]
            request_words = [
                word for word in free_words if (word["start"] + word["end"]) / 2 >= wake_end
            ]
        elif self.total_bytes <= self.followup_until:
            request_words = free_words
        else:
            return result

        command_tail = command_words[2:]
        has_command = (
            command_wake
            and all(word["word"] != "[unk]" for word in command_tail)
            and any(word["conf"] >= 0.65 for word in command_tail)
        )
        if addressed and not has_command and all(word["word"] == "[unk]" for word in request_words):
            seconds = DIALOGUE_SECONDS if self.dialogue_followup else FOLLOWUP_SECONDS
            self.followup_until = self.total_bytes + seconds * BYTES_PER_SECOND
            return {"dictation": "", "awaiting": "command", "wake": True}

        if command_wake:
            result["text"] = " ".join(word["word"] for word in command_words)
            result["result"] = command_words

        request = " ".join(word["word"] for word in request_words)
        result["dictation"] = request
        result["dictationWords"] = request_words
        if addressed:
            result["wake"] = True
        if not addressed and self.dialogue_followup and request:
            result["dialogueContinuation"] = True
        if addressed or (request_words and not self.commands_only):
            self.followup_until = 0
            self.dialogue_followup = False
            self.commands_only = False
        return result

    def preview(self):
        if self.total_bytes < self.next_preview:
            return None
        self.next_preview = self.total_bytes + PREVIEW_INTERVAL
        words = json.loads(self.dictation.PartialResult()).get("partial", "").split()
        wake = not self.assistant_until and " ".join(words[:2]) in self.wake_phrases
        if self.assistant_until:
            if not words:
                return None
        elif wake:
            words = words[2:]
        elif self.commands_only:
            return None
        elif self.total_bytes > self.followup_until:
            command = json.loads(self.commands.PartialResult()).get("partial", "").split()
            if " ".join(command[:2]) not in self.wake_phrases:
                return None
            if len(words) <= 2:
                words = []
        elif not words:
            return None

        text = " ".join(words)
        preview = (text, wake)
        if preview == self.last_preview:
            return None
        self.last_preview = preview
        return {"preview": text, "wake": True} if wake else {"preview": text}

    def set_mode(self, mode):
        self.commands.Reset()
        self.dictation.Reset()
        self.dialogue_followup = mode in {"F", "C"}
        self.followup_until = self.total_bytes + DIALOGUE_SECONDS * BYTES_PER_SECOND if self.dialogue_followup else 0
        self.commands_only = mode == "C"
        self.last_preview = None
        self.assistant_until = self.total_bytes + ASSISTANT_SECONDS * BYTES_PER_SECOND if mode == "Q" else 0

    def has_wake(self, words):
        return (
            " ".join(word["word"] for word in words[:2]) in self.wake_phrases
            and all(word["conf"] >= 0.7 for word in words[:2])
        )

    def corroborates_wake(self, free_words, command_words):
        phrase = " ".join(word["word"] for word in free_words[:2])
        command_phrase = " ".join(word["word"] for word in command_words[:2])
        if len(free_words) < 2 or command_phrase not in self.wake_phrases:
            return False

        pairs = list(zip(free_words[:2], command_words[:2]))
        if phrase == command_phrase:
            if all(
                min(free["conf"], command["conf"]) >= 0.5
                and max(free["conf"], command["conf"]) >= 0.85
                for free, command in pairs
            ):
                return True
        elif (
            (free_words[0]["word"], command_words[0]["word"]) != ("hay", "hey")
            or free_words[1]["word"] != command_words[1]["word"]
            or free_words[0]["conf"] < 0.75
        ):
            return False

        # For lower-confidence results, both decoders must support the same
        # words in the same span of audio. Open dictation can spell "hey" as "hay".
        return all(
            min(free["conf"], command["conf"]) >= 0.6
            and all(
                mark in free and mark in command and abs(free[mark] - command[mark]) <= 0.2
                for mark in ("start", "end")
            )
            for free, command in pairs
        )


def main(model_path, dictation_path, grammar, wake_phrases):
    SetLogLevel(-1)
    model = Model(model_path)
    dictation_model = Model(dictation_path) if dictation_path != model_path else model
    recognizer = CommandRecognizer(model, dictation_model, grammar, wake_phrases)
    microphone_gain = read_microphone_gain()
    audio_env = os.environ.copy()
    runtime_dir = f"/run/user/{os.getuid()}"
    if os.path.isdir(runtime_dir):
        audio_env.setdefault("XDG_RUNTIME_DIR", runtime_dir)
    try:
        recorder = subprocess.Popen(recorder_command(), env=audio_env, stdout=subprocess.PIPE)
    except FileNotFoundError:
        print("Install pipewire-bin or pulseaudio-utils to capture the default microphone.", file=sys.stderr)
        return 1

    try:
        mode = "R"
        started = False
        while audio := recorder.stdout.read(CHUNK_BYTES):
            if not started:
                print(json.dumps({"listening": True}), flush=True)
                started = True
            # Q captures an assistant question, F a local answer, C local commands, and M discards mic frames.
            if select.select([sys.stdin], [], [], 0)[0]:
                controls = os.read(sys.stdin.fileno(), 4096)
                if not controls:
                    return 0
                for control in controls:
                    mode = chr(control)
                    recognizer.set_mode(mode)
                    print(json.dumps({"mode": mode}), flush=True)
                continue
            if mode == "M":
                continue
            result = recognizer.accept(amplify_audio(audio, microphone_gain))
            if result and (result.get("text") or any(key in result for key in (
                "preview", "dictation", "assistantQuestion", "assistantTimedOut", "followupTimedOut"
            ))):
                print(json.dumps(result), flush=True)
    finally:
        recorder.stdout.close()
        recorder.terminate()
        try:
            recorder.wait(timeout=1)
        except subprocess.TimeoutExpired:
            recorder.kill()
            recorder.wait()

    print("Microphone capture ended. Check the default audio input.", file=sys.stderr)
    return os.EX_TEMPFAIL


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_recording)
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4])))
