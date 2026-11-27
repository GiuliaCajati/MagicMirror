import json
import os
import shutil
import signal
import subprocess
import sys

from vosk import KaldiRecognizer, Model, SetLogLevel


SAMPLE_RATE = 16000
CHUNK_BYTES = 3200  # 100 ms of 16-bit mono audio.


def stop_recording(_signal, _frame):
    raise SystemExit(0)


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


def main(model_path, grammar):
    SetLogLevel(-1)
    recognizer = KaldiRecognizer(Model(model_path), SAMPLE_RATE, grammar)
    recognizer.SetWords(True)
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
        audio = recorder.stdout.read(CHUNK_BYTES)
        if audio:
            print(json.dumps({"listening": True}), flush=True)
        while audio:
            if recognizer.AcceptWaveform(audio):
                result = json.loads(recognizer.Result())
                if result.get("text"):
                    print(json.dumps(result), flush=True)
            audio = recorder.stdout.read(CHUNK_BYTES)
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
    sys.exit(main(sys.argv[1], sys.argv[2]))
