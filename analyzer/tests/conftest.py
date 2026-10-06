"""Test harness for analyzer.py.

The real module loads a ~500MB HuggingFace model at PoliticalBiasAnalyzer()
construction time. Tests must be fast and hermetic, so `transformers.pipeline`
is replaced with a controllable fake before the module is imported.

Run from the repo root:  pip install pytest && pytest analyzer/tests
"""
import os
import sys
import types

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))


class FakeSentiment:
    """Stand-in for the HF sentiment pipeline. Set `.scores` per test."""

    def __init__(self):
        self.scores = {'positive': 0.0, 'negative': 0.0, 'neutral': 1.0}

    def __call__(self, text):
        return [[{'label': label, 'score': score} for label, score in self.scores.items()]]


_fake = FakeSentiment()
sys.modules['transformers'] = types.SimpleNamespace(pipeline=lambda *args, **kwargs: _fake)

import analyzer as analyzer_module  # noqa: E402


@pytest.fixture
def module():
    return analyzer_module


@pytest.fixture
def fake_sentiment():
    _fake.scores = {'positive': 0.0, 'negative': 0.0, 'neutral': 1.0}
    return _fake


@pytest.fixture
def bias_analyzer(fake_sentiment):
    return analyzer_module.PoliticalBiasAnalyzer()
