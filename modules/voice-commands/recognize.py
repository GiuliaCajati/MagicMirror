import fcntl
import json
import os
import select
import shutil
import signal
import subprocess
import sys
import termios
import time
from array import array
from collections import deque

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
REPLAY_CHUNKS = 60  # Six seconds of 100 ms capture frames for the current utterance.


def report_timing(event, **fields):
    print("Voice timing " + json.dumps({"event": event, **fields}), file=sys.stderr, flush=True)


class CaptureTiming:
    def __init__(self, stream):
        self.stream = stream
        self.reset(time.monotonic())

    def reset(self, timestamp):
        self.start = timestamp
        self.decoded_bytes = self.muted_bytes = 0
        self.decode_seconds = self.peak_seconds = 0
        self.overruns = self.pipe_bytes = 0

    def count(self, audio, started, muted):
        now = time.monotonic()
        length = len(audio)
        if muted:
            self.muted_bytes += length
        else:
            elapsed = now - started
            self.decoded_bytes += length
            self.decode_seconds += elapsed
            self.peak_seconds = max(self.peak_seconds, elapsed)
            self.overruns += elapsed > length / BYTES_PER_SECOND
        pending = array("i", [0])
        try:
            fcntl.ioctl(self.stream.fileno(), termios.FIONREAD, pending, True)
            self.pipe_bytes = max(self.pipe_bytes, pending[0])
        except (AttributeError, OSError):
            pass
        if now - self.start >= 5:
            report_timing("capture", elapsed_ms=round((now - self.start) * 1000),
                          audio_ms=round(self.decoded_bytes * 1000 / BYTES_PER_SECOND),
                          muted_ms=round(self.muted_bytes * 1000 / BYTES_PER_SECOND),
                          decode_ms=round(self.decode_seconds * 1000), peak_ms=round(self.peak_seconds * 1000),
                          late_chunks=self.overruns, pipe_ms_at_least=round(self.pipe_bytes * 1000 / BYTES_PER_SECOND))
            self.reset(now)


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
    def __init__(self, model, dictation_model, grammar, wake_phrases, fast_commands=(), timing=None):
        self.wake_phrases = set(wake_phrases)
        self.wake_names = {phrase.split()[-1] for phrase in self.wake_phrases}
        self.fast_commands = {tuple(command.split()) for command in fast_commands}
        self.fast_prefixes = {words[:length] for words in self.fast_commands for length in range(len(words) + 1)}
        self.timing = timing
        self.commands = KaldiRecognizer(model, SAMPLE_RATE, grammar)
        self.commands.SetWords(True)
        self.quick = KaldiRecognizer(model, SAMPLE_RATE)
        self.quick.SetWords(True)
        self.dictation = KaldiRecognizer(dictation_model, SAMPLE_RATE) if dictation_model is not model else None
        if self.dictation:
            self.dictation.SetWords(True)
        self.decoded_bytes = dict.fromkeys(("commands", "quick", "dictation"), 0)
        self.decoder_offset = self.decoded_bytes.copy()
        self.replay = deque(maxlen=REPLAY_CHUNKS)
        self.replay_truncated = False
        self.speech_at = None
        self.full_turn = False
        self.held_command = None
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
        self.decode("commands", chunk)
        if self.full_turn:
            return self.finish_dictation() if self.decode("dictation", chunk) else self.preview()

        if self.dictation:
            self.replay_truncated |= len(self.replay) == self.replay.maxlen
            self.replay.append(chunk)
        # An unrestricted decoder determines the endpoint. A constrained decoder
        # can end early when a word is outside its grammar.
        if not self.decode("quick", chunk):
            return self.preview()

        command = self.decoder_result("commands")
        free = self.decoder_result("quick")
        if self.needs_dictation(command, free):
            if self.can_replay(command, free):
                self.held_command = command
                return self.start_dictation("quick_disagreement")
            self.clear_replay()
            self.last_preview = None
            if self.timing:
                self.timing("recognition", decoder="quick", decision="speech_exceeded_replay")
            return None
        self.clear_replay()
        return self.route(command, free, "quick")

    def decode(self, name, audio):
        self.decoded_bytes[name] += len(audio)
        self.decoder_offset[name] = (self.total_bytes - self.decoded_bytes[name]) / BYTES_PER_SECOND
        return getattr(self, name).AcceptWaveform(audio)

    def decoder_result(self, name):
        # Vosk's word timestamps count the audio fed to that recognizer, including
        # across Reset(). Align all results to the capture clock after a gap/replay.
        result = json.loads(getattr(self, name).Result())
        offset = self.decoder_offset[name]
        if offset:
            for word in result.get("result", []):
                word["start"] += offset
                word["end"] += offset
        return result

    def start_dictation(self, reason):
        audio = b"".join(self.replay)
        self.clear_replay()
        self.quick.Reset()
        self.full_turn = True
        if self.timing:
            self.timing("dictation", reason=reason, replay_ms=round(len(audio) * 1000 / BYTES_PER_SECOND))
        if self.decode("dictation", audio):
            return self.finish_dictation()
        return None

    def clear_replay(self):
        self.replay.clear()
        self.replay_truncated = False
        self.speech_at = None

    def can_replay(self, *final_results):
        if not self.replay_truncated:
            return True
        begins = [result["result"][0]["start"] for result in final_results if result.get("result")]
        if begins:
            replay_start = (self.total_bytes - sum(map(len, self.replay))) / BYTES_PER_SECOND
            return min(begins) >= replay_start
        # A long gap may fill the ring with silence. Allow a recent first partial
        # after that gap, with a second of margin for the decoder to hear it.
        return self.speech_at is not None and self.total_bytes - self.speech_at <= (REPLAY_CHUNKS - 10) * CHUNK_BYTES

    def finish_dictation(self):
        command = self.held_command
        if command is None:
            command = self.decoder_result("commands")
        else:
            self.commands.Reset()
            self.held_command = None
        result = self.route(command, self.decoder_result("dictation"), "dictation")
        self.full_turn = bool(self.assistant_until or (self.dialogue_followup and not self.commands_only))
        return result

    def wake_tail(self, words):
        # The relaxed spelling and leading unknown only select a decoder. The
        # finalized wake still has to pass has_wake()/corroborates_wake().
        if words and words[0] == "[unk]":
            words = words[1:]
        wake = ["hey", *words[1:2]] if words and words[0] == "hay" else words[:2]
        return words[2:] if " ".join(wake) in self.wake_phrases else None

    def uncertain_wake(self, words):
        if words and words[0] == "[unk]":
            words = words[1:]
        return bool(words and (words[0] in self.wake_names or (len(words) >= 2 and words[0] in {"hey", "hay"})))

    def needs_dictation(self, command, free):
        if not self.dictation:
            return False
        command_words = self.command_words(command)
        free_words = free.get("result", [])
        command_terms = [word["word"] for word in command_words]
        free_terms = [word["word"] for word in free_words]
        command_tail = self.wake_tail(command_terms)
        free_tail = self.wake_tail(free_terms)
        if command_tail is None and free_tail is None:
            if self.uncertain_wake(command_terms) or self.uncertain_wake(free_terms):
                return True
            if self.total_bytes > self.followup_until or not (command_terms or free_terms):
                return False
            command_tail, free_tail = command_terms, free_terms
        verified_wake = (self.has_wake(command_words) or self.has_wake(free_words)
                         or self.corroborates_wake(free_words, command_words))
        if verified_wake and not any(term != "[unk]" for term in
                                     (command_tail if command_tail is not None else command_terms)
                                     + (free_tail if free_tail is not None else free_terms)):
            # A wake by itself just opens the command window.
            return False
        if command_tail is None or free_tail is None or tuple(free_tail) not in self.fast_commands:
            return True
        if command_tail != free_tail:
            return True
        if not verified_wake and self.total_bytes > self.followup_until:
            return True
        count = len(free_tail)
        return any(word["conf"] < 0.8 for word in command_words[-count:] + free_words[-count:])

    @staticmethod
    def command_words(result):
        words = result.get("result", [])
        # The grammar can report a short onset noise before the wake phrase.
        if words and words[0]["word"] == "[unk]" and words[0]["end"] - words[0]["start"] <= 0.3:
            return words[1:]
        return words

    def route(self, result, free, decoder):
        self.last_preview = None
        if self.assistant_until:
            question = free.get("text", "").strip()
            if question:
                self.assistant_until = 0
                return {"assistantQuestion": question}
            return None
        free_words = free.get("result", [])
        command_words = self.command_words(result)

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
            if self.timing and (free_words or command_words):
                self.timing("recognition", decoder=decoder, decision="no_verified_wake")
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
            if self.timing:
                self.timing("recognition", decoder=decoder, decision="awaiting_command")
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
        if self.timing and (addressed or request):
            self.timing("recognition", decoder=decoder, decision="addressed" if addressed else "followup")
        if addressed or (request_words and not self.commands_only):
            self.followup_until = 0
            self.dialogue_followup = False
            self.commands_only = False
        return result

    def preview(self):
        if self.total_bytes < self.next_preview:
            return None
        self.next_preview = self.total_bytes + PREVIEW_INTERVAL
        decoder = self.dictation if self.full_turn else self.quick
        words = json.loads(decoder.PartialResult()).get("partial", "").split()
        wake = not self.assistant_until and " ".join(words[:2]) in self.wake_phrases
        if self.dictation and not self.full_turn:
            command = json.loads(self.commands.PartialResult()).get("partial", "").split()
            if self.speech_at is None and any(word != "[unk]" for word in words + command):
                self.speech_at = self.total_bytes
            tails = (self.wake_tail(words), self.wake_tail(command))
            open_ended = any(tail and "[unk]" not in tail and tuple(tail) not in self.fast_prefixes for tail in tails)
            uncertain = any(tail is None and self.uncertain_wake(terms) for tail, terms in zip(tails, (words, command)))
            if (open_ended or uncertain) and self.can_replay():
                result = self.start_dictation("open_ended_prefix")
                if result is not None:
                    return result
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
        self.quick.Reset()
        if self.dictation:
            self.dictation.Reset()
        self.clear_replay()
        self.held_command = None
        self.full_turn = self.dictation is not None and mode in {"F", "Q"}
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


def main(model_path, dictation_path, grammar, wake_phrases, fast_commands=()):
    SetLogLevel(-1)
    timing = report_timing if os.getenv("MM_VOICE_TIMING") == "1" else None
    load_started = time.monotonic() if timing else None
    model = Model(model_path)
    dictation_model = Model(dictation_path) if dictation_path != model_path else model
    recognizer = CommandRecognizer(model, dictation_model, grammar, wake_phrases, fast_commands, timing)
    if timing:
        timing("models_loaded", duration_ms=round((time.monotonic() - load_started) * 1000),
               separate_dictation=dictation_model is not model)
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
        capture_timing = CaptureTiming(recorder.stdout) if timing else None
        while audio := recorder.stdout.read(CHUNK_BYTES):
            if not started:
                print(json.dumps({"listening": True}), flush=True)
                started = True
            # Q captures an assistant question, F a local answer, C local commands, and M discards mic frames.
            muted = mode == "M"
            if select.select([sys.stdin], [], [], 0)[0]:
                controls = os.read(sys.stdin.fileno(), 4096)
                if not controls:
                    return 0
                for control in controls:
                    mode = chr(control)
                    muted |= mode == "M"
                    recognizer.set_mode(mode)
                    print(json.dumps({"mode": mode}), flush=True)
            if muted:
                # A frame straddling an acknowledgment out of mute can still
                # hold feedback audio. Mode changes between listening states
                # can safely retain the frame.
                if capture_timing:
                    capture_timing.count(audio, 0, muted=True)
                continue
            decode_started = time.monotonic() if capture_timing else None
            result = recognizer.accept(amplify_audio(audio, microphone_gain))
            if capture_timing:
                capture_timing.count(audio, decode_started, muted=False)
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
    fast_commands = json.loads(sys.argv[5]) if len(sys.argv) > 5 else ()
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4]), fast_commands))
