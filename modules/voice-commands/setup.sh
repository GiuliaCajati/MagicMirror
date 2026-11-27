#!/bin/sh
set -eu

module_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
data_dir="$module_dir/.voice-data"

if [ "${1:-}" = "--piper" ]; then
	if ! command -v pw-play >/dev/null 2>&1; then
		echo "Install pipewire-bin on the Pi for Piper playback." >&2
		exit 1
	fi
	python3 -m venv "$data_dir/.piper-venv"
	piper_python="$data_dir/.piper-venv/bin/python"
	"$piper_python" -m pip install --disable-pip-version-check --only-binary=:all: 'piper-tts==1.8.0'
	piper_voice=en_US-lessac-medium
	piper_voices="$data_dir/piper-voices"
	if [ ! -s "$piper_voices/$piper_voice.onnx" ] || [ ! -s "$piper_voices/$piper_voice.onnx.json" ]; then
		download_dir=$(mktemp -d "$data_dir/download.XXXXXX")
		trap 'rm -rf -- "$download_dir"' EXIT
		"$piper_python" -m piper.download_voices --download-dir "$download_dir" "$piper_voice"
		mkdir -p "$piper_voices"
		mv "$download_dir/$piper_voice.onnx" "$download_dir/$piper_voice.onnx.json" "$piper_voices/"
	fi
	echo "The Piper voice is installed. Restart MagicMirror as the desktop user."
	exit 0
fi

for tool in python3 curl unzip; do
	if ! command -v "$tool" >/dev/null 2>&1; then
		echo "Missing $tool. Install python3-venv, curl, and unzip on the Pi." >&2
		exit 1
	fi
done
if ! command -v parec >/dev/null 2>&1 && ! command -v pw-record >/dev/null 2>&1; then
	echo "Install pipewire-bin or pulseaudio-utils on the Pi to record audio." >&2
	exit 1
fi

if ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
	echo "Install Chromium for browser voice controls." >&2
fi
if ! command -v espeak-ng >/dev/null 2>&1; then
	echo "Install espeak-ng for spoken replies." >&2
fi

mkdir -p "$data_dir"
python3 -m venv "$data_dir/.venv"
"$data_dir/.venv/bin/python" -m pip install --disable-pip-version-check 'vosk==0.3.45'

install_model () (
	model_name=$1
	destination=$2
	if [ -f "$destination/am/final.mdl" ]; then
		exit 0
	fi
	download_dir=$(mktemp -d "$data_dir/download.XXXXXX")
	trap 'rm -rf -- "$download_dir"' EXIT
	curl --fail --location --retry 2 --connect-timeout 15 \
		"https://alphacephei.com/vosk/models/$model_name.zip" -o "$download_dir/model.zip"
	unzip -q "$download_dir/model.zip" -d "$download_dir"
	mv -T -- "$download_dir/$model_name" "$destination"
)

install_model vosk-model-small-en-us-0.15 "$data_dir/model"
install_model vosk-model-en-us-0.22-lgraph "$data_dir/dictation-model"

# Shorten the pauses used when the decoder is uncertain. Keep the stock
# threshold for confident words and preserve local overrides.
sed -i \
	-e 's/^--endpoint\.rule3\.min-trailing-silence=1\.0$/--endpoint.rule3.min-trailing-silence=0.65/' \
	-e 's/^--endpoint\.rule4\.min-trailing-silence=2\.0$/--endpoint.rule4.min-trailing-silence=1.25/' \
	"$data_dir/dictation-model/conf/model.conf"

echo "Voice commands are installed. Restart MagicMirror as the desktop user."
