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

    def timed_words(self, phrase, confidence, start=0.4):
        return [
            {**word, "start": start + index * 0.3, "end": start + index * 0.3 + 0.25}
            for index, word in enumerate(self.words(phrase, confidence))
        ]

    def transcripts(self, free_results, constrained_results):
        self.recognizer.commands = Mock()
        self.recognizer.dictation = Mock()
        self.recognizer.dictation.AcceptWaveform.return_value = True
        for decoder, results in (
            (self.recognizer.dictation, free_results), (self.recognizer.commands, constrained_results),
        ):
            decoder.Result.side_effect = [
                json.dumps({"text": " ".join(word["word"] for word in words), "result": words})
                for words in results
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

    def test_uses_aligned_moderate_wakes_and_recovers_the_hey_homophone(self):
        command = self.timed_words("hey magic open calendar", [0.64, 0.68, 0.95, 0.95])
        for onset, confidence in (("hey", 0.65), ("hay", 0.8)):
            with self.subTest(onset=onset):
                free = self.timed_words(f"{onset} magic open calendar", [confidence, 0.62, 0.95, 0.95], start=0.45)
                self.assertFalse(self.recognizer.has_wake(free))
                self.assertFalse(self.recognizer.has_wake(command))
                self.transcripts([free], [command])
                utterance = self.recognizer.accept(bytes(3200))
                self.assertEqual(utterance["dictation"], "open calendar")
                self.assertEqual(utterance["text"], "hey magic open calendar")

    def test_weaker_evidence_must_match_the_wake_and_its_timing(self):
        command = self.timed_words("hey magic", [0.65, 0.64])
        for phrase, score, start in (
            ("hey magic", 0.65, 1.0), ("i said hey magic", 0.99, 0.4),
            ("hey mirror", 0.65, 0.4), ("hi magic", 0.99, 0.4), ("hay magic", 0.65, 0.4),
        ):
            with self.subTest(phrase=phrase, score=score, start=start):
                words = self.timed_words(phrase, [score] * len(phrase.split()), start)
                self.assertFalse(self.recognizer.corroborates_wake(words, command))

    def test_a_weak_constrained_wake_does_not_expose_background_dictation(self):
        free = self.timed_words("i said hey magic last night", [0.95] * 6)
        command = self.timed_words("hey magic", [0.65, 0.64])
        self.transcripts([free], [command])
        utterance = self.recognizer.accept(bytes(3200))
        self.assertNotIn("dictation", utterance)
        self.assertNotIn("awaiting", utterance)
        self.assertEqual(self.recognizer.followup_until, 0)

    def test_standalone_wake_opens_followup_when_the_grammar_appends_noise(self):
        wake = self.timed_words("hey magic", [0.9, 0.9])
        request = self.timed_words("open calendar", [0.9, 0.9], start=1.5)
        for phrase, scores in (
            ("hey magic [unk]", [0.9, 0.9, 0.8]),
            ("hey magic open calendar", [0.9, 0.9, 0.48, 0.55]),
        ):
            with self.subTest(phrase=phrase):
                self.transcripts([wake, request], [self.timed_words(phrase, scores), request])
                self.assertEqual(self.recognizer.accept(bytes(3200)), {"dictation": "", "awaiting": "command", "wake": True})
                self.assertEqual(self.recognizer.accept(bytes(3200))["dictation"], "open calendar")
                self.assertEqual(self.recognizer.followup_until, 0)

    def test_preserves_a_confident_command_heard_after_the_wake_by_the_grammar(self):
        free = self.timed_words("hey magic", [0.9, 0.9])
        command = self.timed_words("hey magic open calendar", [0.9, 0.9, 0.9, 0.9])
        self.transcripts([free], [command])
        utterance = self.recognizer.accept(bytes(3200))
        self.assertEqual(utterance["text"], "hey magic open calendar")
        self.assertTrue(utterance["wake"])
        self.assertNotIn("awaiting", utterance)

    def test_wake_is_reported_in_a_partial_result_before_the_command_endpoint(self):
        wake_and_command = self.timed_words("hey magic open calendar", [0.95] * 4)
        self.transcripts([wake_and_command], [wake_and_command])
        self.recognizer.dictation.AcceptWaveform.side_effect = [False, True]
        self.recognizer.dictation.PartialResult.return_value = json.dumps({"partial": "hey magic open"})
        self.assertEqual(self.recognizer.accept(bytes(3200)), {"preview": "open", "wake": True})
        result = self.recognizer.accept(bytes(3200))
        self.assertTrue(result["wake"])
        self.assertEqual(result["dictation"], "open calendar")

    def test_only_a_wake_at_the_start_of_dictation_wakes_from_a_preview(self):
        self.recognizer.dictation.AcceptWaveform.return_value = False
        self.recognizer.dictation.PartialResult.return_value = json.dumps({"partial": "somebody said hey magic"})
        self.recognizer.commands.PartialResult.return_value = json.dumps({"partial": ""})
        self.assertIsNone(self.recognizer.accept(bytes(3200)))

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
