import importlib.util
import io
import json
import sys
import unittest
from array import array
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import Mock, patch


RECOGNIZER = Path(__file__).parents[4] / "modules" / "voice-commands" / "recognize.py"
spec = importlib.util.spec_from_file_location("recognize", RECOGNIZER)
recognize = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {"vosk": Mock()}):
    spec.loader.exec_module(recognize)


class MicrophoneGainTest(unittest.TestCase):
    def test_boosts_quiet_speech_and_preserves_pcm_length(self):
        audio = array("h", [-80, 0, 200, -300]).tobytes()
        self.assertEqual(
            recognize.amplify_audio(audio, 2),
            array("h", [-160, 0, 400, -600]).tobytes(),
        )

    def test_limits_gain_by_peak_without_clipping(self):
        audio = array("h", [-20000, 10000, 0]).tobytes()
        self.assertEqual(
            recognize.amplify_audio(audio, 4),
            array("h", [-32767, 16383, 0]).tobytes(),
        )
        full_scale = array("h", [-32768, 100]).tobytes()
        self.assertEqual(recognize.amplify_audio(full_scale, 4), full_scale)

    def test_preserves_silence_and_unity_gain(self):
        silence = bytes(3200)
        self.assertEqual(recognize.amplify_audio(silence, 4), silence)
        audio = array("h", [-20000, 10000, 0]).tobytes()
        self.assertEqual(recognize.amplify_audio(audio, 1), audio)

    def test_accepts_custom_gain_and_recovers_from_invalid_values(self):
        with patch.dict(recognize.os.environ, {"MM_VOICE_GAIN": "3.5"}):
            self.assertEqual(recognize.read_microphone_gain(), 3.5)
        for value in ("0", "9", "nan", "inf", "loud"):
            with self.subTest(value=value):
                with patch.dict(recognize.os.environ, {"MM_VOICE_GAIN": value}), redirect_stderr(io.StringIO()):
                    self.assertEqual(recognize.read_microphone_gain(), recognize.DEFAULT_MIC_GAIN)


class WakeRecognitionTest(unittest.TestCase):
    def setUp(self):
        self.recognizer = recognize.CommandRecognizer(None, None, "[]", ["hey magic", "hey mirror"])

    @staticmethod
    def words(phrase, confidence):
        return [
            {"word": word, "conf": score}
            for word, score in zip(phrase.split(), confidence)
        ]

    def test_uses_exact_agreement_when_each_decoder_is_uncertain_about_a_different_word(self):
        free = self.words("hey magic", [0.9, 0.6])
        command = self.words("hey magic", [0.6, 0.9])
        self.assertFalse(self.recognizer.has_wake(free))
        self.assertFalse(self.recognizer.has_wake(command))
        self.assertTrue(self.recognizer.corroborates_wake(free, command))

    def test_rejects_mismatched_wakes_and_insufficient_confidence(self):
        free = self.words("hey magic", [0.9, 0.6])
        for phrase, confidence in (
            ("hey mirror", [0.6, 0.9]),
            ("hey magic", [0.4, 0.9]),
            ("hey magic", [0.6, 0.8]),
            ("hey", [0.9]),
        ):
            with self.subTest(phrase=phrase, confidence=confidence):
                self.assertFalse(self.recognizer.corroborates_wake(free, self.words(phrase, confidence)))

    def test_corroborated_wake_makes_the_command_available_to_the_router(self):
        transcript = "hey magic open calendar"
        self.recognizer.commands = Mock()
        self.recognizer.commands.Result.return_value = json.dumps({
            "text": transcript, "result": self.words(transcript, [0.6, 0.9, 0.9, 0.9]),
        })
        self.recognizer.dictation = Mock()
        self.recognizer.dictation.AcceptWaveform.return_value = True
        self.recognizer.dictation.Result.return_value = json.dumps({
            "text": transcript, "result": self.words(transcript, [0.9, 0.6, 0.9, 0.9]),
        })
        self.assertEqual(self.recognizer.accept(bytes(3200))["dictation"], "open calendar")

    def test_local_question_captures_one_unaddressed_followup(self):
        self.recognizer.commands = Mock()
        self.recognizer.dictation = Mock()
        self.recognizer.dictation.AcceptWaveform.return_value = True
        transcripts = [("hey magic type", [1, 1, 1]), ("close all open windows", [1, 1, 1, 1]), ("background speech", [1, 1])]
        for decoder in (self.recognizer.commands, self.recognizer.dictation):
            decoder.Result.side_effect = [
                json.dumps({"text": phrase, "result": self.words(phrase, scores)})
                for phrase, scores in transcripts
            ]
        self.assertEqual(self.recognizer.accept(bytes(3200))["dictation"], "type")
        self.recognizer.set_mode("F")
        result = self.recognizer.accept(bytes(3200))
        self.assertEqual(result["dictation"], "close all open windows")
        self.assertTrue(result["dialogueContinuation"])
        self.assertNotIn("dictation", self.recognizer.accept(bytes(3200)))

    def test_local_question_times_out_to_normal_recognition(self):
        self.recognizer.set_mode("F")
        self.recognizer.total_bytes = self.recognizer.followup_until
        self.assertEqual(self.recognizer.accept(bytes(3200)), {"followupTimedOut": True, "dialogue": True})
        self.assertFalse(self.recognizer.dialogue_followup)
        self.assertEqual(self.recognizer.followup_until, 0)

    def test_command_followup_keeps_its_deadline_across_background_speech(self):
        self.recognizer.commands = Mock()
        self.recognizer.dictation = Mock()
        self.recognizer.dictation.AcceptWaveform.return_value = True
        for decoder in (self.recognizer.commands, self.recognizer.dictation):
            decoder.Result.side_effect = [
                json.dumps({"text": phrase, "result": self.words(phrase, [1, 1])})
                for phrase in ("background speech", "volume up")
            ]
        self.recognizer.set_mode("C")
        deadline = self.recognizer.followup_until
        self.assertTrue(self.recognizer.accept(bytes(3200))["dialogueContinuation"])
        utterance = self.recognizer.accept(bytes(3200))
        self.assertEqual(utterance["dictation"], "volume up")
        self.assertTrue(utterance["dialogueContinuation"])
        self.assertEqual(self.recognizer.followup_until, deadline)
        self.recognizer.total_bytes = deadline
        self.assertEqual(self.recognizer.accept(bytes(3200)), {"followupTimedOut": True, "dialogue": True})


if __name__ == "__main__":
    unittest.main()
