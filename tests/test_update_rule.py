"""The sentence the app's "Check for updates" tells the user to say is one the agent's rules recognise.

The app only looks for a newer version. The agent does the update, so the rule that tells it how must name the same
sentence the app shows, in English and in Arabic. Change one without the other and this fails.
"""
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
RULES = (REPO / ".claude" / "rules" / "privacy.md").read_text(encoding="utf-8")


def sentence(lang: str) -> str:
    text = (REPO / "ui" / "src" / "messages" / lang / "settings.ts").read_text(encoding="utf-8")
    found = re.search(r'"settings\.update\.sentence":\s*"([^"]+)"', text)
    assert found, f"{lang}/settings.ts has no settings.update.sentence"
    return found.group(1)


class UpdateRuleTests(unittest.TestCase):
    def test_the_english_sentence_is_in_the_rule(self):
        self.assertIn(sentence("en"), RULES)

    def test_the_arabic_sentence_is_in_the_rule(self):
        self.assertIn(sentence("ar"), RULES)

    def test_the_rule_runs_the_update_the_way_the_copy_follows(self):
        self.assertIn("privacy.py update --remote", RULES)
        self.assertIn("@{upstream}", RULES)


if __name__ == "__main__":
    unittest.main()
