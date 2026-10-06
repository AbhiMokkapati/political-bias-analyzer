"""Regression + standing tests from the correctness audit."""
import ast
import os

import pytest

THIS_DIR = os.path.dirname(__file__)
ANALYZER_PATH = os.path.join(THIS_DIR, '..', 'analyzer.py')

FILLER = ' '.join(['word'] * 40)


def good_article(url='http://example.test/a1'):
    return {
        'title': 'Senate passes a bill',
        'description': FILLER,
        'content': FILLER,
        'url': url,
        'source': {'name': 'The Guardian', 'url': 'https://example.test'},
        'publishedAt': '2026-10-04T10:00:00Z',
        'image': '',
    }


# --------------------------------------------------------------------------
# Silent-failure exit codes (a green scheduled run that synced nothing)
# --------------------------------------------------------------------------

@pytest.fixture
def pipeline_env(module, monkeypatch, tmp_path):
    """main() with every network/model dependency replaced by a fake."""
    monkeypatch.setenv('GNEWS_API_KEY', 'fake')
    monkeypatch.delenv('NYT_API_KEY', raising=False)
    monkeypatch.delenv('GUARDIAN_API_KEY', raising=False)
    monkeypatch.setattr(module.time, 'sleep', lambda *_: None)
    monkeypatch.setattr(module, 'SCRIPT_DIR', str(tmp_path))

    state = {'articles': [good_article()], 'sync_ok': True}

    class FakeGNews:
        def __init__(self, key):
            pass

        def collect_multiple_queries(self, queries, max_per_query=10):
            return list(state['articles'])

        def get_top_headlines(self, **kwargs):
            return []

    class FakeAnalyzer:
        def analyze_article(self, article):
            return {**article, 'sentiment': {'overall': 'neutral'},
                    'bias': {'direction': 'neutral', 'strength': 0.0}}

    class FakeSync:
        def __init__(self, *args, **kwargs):
            pass

        def send_article(self, article):
            return state['sync_ok']

        def trigger_stats_update(self):
            return True

    monkeypatch.setattr(module, 'GNewsCollector', FakeGNews)
    monkeypatch.setattr(module, 'PoliticalBiasAnalyzer', FakeAnalyzer)
    monkeypatch.setattr(module, 'BackendSync', FakeSync)
    return state


def test_main_fails_when_no_articles_reach_the_backend(module, pipeline_env):
    pipeline_env['sync_ok'] = False
    with pytest.raises(SystemExit) as exc:
        module.main()
    assert exc.value.code == 1


def test_main_fails_when_no_source_returns_articles(module, pipeline_env):
    pipeline_env['articles'] = []
    with pytest.raises(SystemExit) as exc:
        module.main()
    assert exc.value.code == 1


def test_main_fails_when_no_api_keys_configured(module, pipeline_env, monkeypatch):
    monkeypatch.delenv('GNEWS_API_KEY')
    with pytest.raises(SystemExit) as exc:
        module.main()
    assert exc.value.code == 1


def test_main_succeeds_when_articles_sync(module, pipeline_env):
    module.main()  # must not raise SystemExit


# --------------------------------------------------------------------------
# Every outbound HTTP call needs a timeout (static check)
# --------------------------------------------------------------------------

def test_every_requests_call_has_a_timeout():
    tree = ast.parse(open(ANALYZER_PATH, encoding='utf-8').read())
    missing = []
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name) and node.func.value.id == 'requests'
                and node.func.attr in {'get', 'post', 'put', 'delete', 'request'}):
            if not any(kw.arg == 'timeout' for kw in node.keywords):
                missing.append(node.lineno)
    assert not missing, f'requests calls without timeout= at lines {missing}'


# --------------------------------------------------------------------------
# Scoring behaviour (standing coverage for the bias/sentiment logic)
# --------------------------------------------------------------------------

def test_attack_language_counts_for_the_attacking_side(bias_analyzer):
    # "radical left" is conservative-negative language: evidence FOR a conservative lean.
    result = bias_analyzer.detect_political_bias('Critics warn the radical left and the radical left agenda grows. ' + FILLER)
    assert result['direction'] == 'conservative'
    assert result['conservativeScore'] > 0 and result['liberalScore'] == 0


def test_mirrored_phrases_produce_mirrored_results(bias_analyzer):
    liberal = bias_analyzer.detect_political_bias('Lawmakers debated voting rights and voting rights again. ' + FILLER)
    conservative = bias_analyzer.detect_political_bias('Lawmakers debated tax cuts and tax cuts again. ' + FILLER)
    assert liberal['direction'] == 'liberal'
    assert conservative['direction'] == 'conservative'
    assert liberal['strength'] == conservative['strength']
    assert liberal['liberalScore'] == conservative['conservativeScore']


def test_no_indicators_is_neutral_with_zero_strength(bias_analyzer):
    result = bias_analyzer.detect_political_bias(FILLER)
    assert result['direction'] == 'neutral'
    assert result['strength'] == 0.0


def test_sentiment_needs_a_margin_over_neutral(bias_analyzer, fake_sentiment):
    # negative barely edges neutral: stays neutral (documented Twitter-model over-calling fix)
    fake_sentiment.scores = {'positive': 0.05, 'negative': 0.50, 'neutral': 0.45}
    assert bias_analyzer.analyze_sentiment(FILLER)['overall'] == 'neutral'
    fake_sentiment.scores = {'positive': 0.05, 'negative': 0.70, 'neutral': 0.25}
    assert bias_analyzer.analyze_sentiment(FILLER)['overall'] == 'negative'


def test_short_text_gets_the_neutral_fallback(bias_analyzer):
    assert bias_analyzer.analyze_sentiment('hi')['overall'] == 'neutral'
    assert bias_analyzer.detect_political_bias('hi')['direction'] == 'unknown'


def test_dedup_drops_same_url_and_same_title(module):
    a = good_article('http://x/1')
    b = {**good_article('http://x/1'), 'title': 'Different title'}
    c = {**good_article('http://x/2'), 'title': '  SENATE passes   a bill '}
    assert module.deduplicate_articles([a, b, c]) == [a]


def test_low_quality_filter_rejects_thin_articles(module):
    thin = {**good_article(), 'description': 'too short', 'content': ''}
    assert module.is_low_quality_article(thin) is not None
    assert module.is_low_quality_article(good_article()) is None


# --------------------------------------------------------------------------
# Same scoring window for every source (cross-source comparability)
# --------------------------------------------------------------------------

def test_scoring_text_is_capped_so_long_articles_are_not_scored_on_more_text(module):
    long_body = ' '.join(f'w{i}' for i in range(2000))
    text = module.build_scoring_text('Headline', 'A short description.', long_body)
    assert len(text.split()) == module.SCORING_WORD_CAP


def test_indicators_past_the_window_do_not_count(bias_analyzer):
    base = {**good_article(), 'description': FILLER, 'content': FILLER}
    short = bias_analyzer.analyze_article(base)
    # A long Guardian-style body with partisan phrases far beyond the window must
    # score the same as the short snippet whose leading text is identical.
    long_tail = ' '.join(['voting rights and tax cuts and radical left'] * 60)
    long = bias_analyzer.analyze_article({**base, 'content': FILLER + ' ' + long_tail})
    assert long['bias'] == short['bias']
    assert long['bias']['direction'] == 'neutral'


def test_duplicated_abstract_is_not_double_counted(module):
    # The NYT mapper puts the abstract in both description and content.
    abstract = 'Lawmakers debated voting rights on Tuesday.'
    text = module.build_scoring_text('Senate debate', abstract, abstract + ' ' + abstract)
    assert text.lower().count('voting rights') == 1


def test_short_articles_are_scored_in_full(module):
    text = module.build_scoring_text('Title here', 'One short description sentence.', 'Another sentence follows.')
    assert text == 'Title here One short description sentence. Another sentence follows.'


# --------------------------------------------------------------------------
# Political-relevance filter
# --------------------------------------------------------------------------

def sports_article(url='http://example.test/sports1'):
    return {**good_article(url), 'title': 'Trojans stun rivals with late comeback win',
            'description': 'The team scored twice in the fourth quarter. ' + FILLER, 'content': FILLER}


def test_relevance_keeps_political_and_drops_sports():
    from relevance import assess_relevance
    assert assess_relevance('Senate passes immigration bill', 'Republicans and Democrats clashed over the bill.')['political']
    assert not assess_relevance('Trojans stun rivals', 'The team scored twice in the fourth quarter of the football game.')['political']


def test_relevance_acronyms_are_case_sensitive():
    from relevance import assess_relevance
    # "ice" (frozen water) must not count as the ICE agency.
    assert assess_relevance('Ice cream shop opens', 'ice and snow and cold drinks')['score'] == 0
    assert assess_relevance('ICE agents detained workers', '')['score'] > 0


def test_relevance_title_hit_scores_higher_than_body_hit():
    from relevance import political_score
    in_title, _ = political_score('Congress votes', 'nothing else here')
    in_body, _ = political_score('A quiet day', 'Congress votes, nothing else here')
    assert in_title > in_body


def test_main_drops_non_political_articles_before_syncing(module, pipeline_env, monkeypatch):
    synced = []
    pipeline_env['articles'] = [good_article('http://example.test/pol'), sports_article()]
    original_sync = module.BackendSync

    class RecordingSync(original_sync):
        def send_article(self, article):
            synced.append(article['url'])
            return True

    monkeypatch.setattr(module, 'BackendSync', RecordingSync)
    module.main()
    assert synced == ['http://example.test/pol']


def test_relevance_filter_can_be_disabled(module, pipeline_env, monkeypatch):
    synced = []
    pipeline_env['articles'] = [good_article('http://example.test/pol'), sports_article()]
    original_sync = module.BackendSync

    class RecordingSync(original_sync):
        def send_article(self, article):
            synced.append(article['url'])
            return True

    monkeypatch.setattr(module, 'BackendSync', RecordingSync)
    monkeypatch.setenv('RELEVANCE_FILTER', '0')
    module.main()
    assert sorted(synced) == ['http://example.test/pol', 'http://example.test/sports1']


def test_main_fails_when_a_big_batch_has_no_political_articles(module, pipeline_env):
    pipeline_env['articles'] = [sports_article(f'http://example.test/s{i}') | {'title': f'Match report number {i}'} for i in range(25)]
    with pytest.raises(SystemExit) as exc:
        module.main()
    assert exc.value.code == 1


@pytest.mark.skipif(
    not all(os.path.exists(os.path.join(THIS_DIR, '..', 'eval', f)) for f in ('labeling_sample.csv', 'holdout_sample.csv')),
    reason='hand-labelled samples live in the gitignored analyzer/eval/ folder',
)
def test_relevance_filter_meets_quality_floor_on_labelled_samples():
    """Guardrail for editing the keyword lists: recall of political articles and
    removal of non-political ones must both stay >= 85% on the local labelled sets."""
    import csv
    from relevance import assess_relevance
    for name in ('labeling_sample.csv', 'holdout_sample.csv'):
        rows = list(csv.DictReader(open(os.path.join(THIS_DIR, '..', 'eval', name), encoding='utf-8-sig', newline='')))
        truth = [((r.get('your_label') or '').strip() or r['claude_label']) != 'not_political' for r in rows]
        pred = [assess_relevance(r['title'], r['snippet'])['political'] for r in rows]
        recall = sum(t and p for t, p in zip(truth, pred)) / sum(truth)
        dropped = sum((not t) and (not p) for t, p in zip(truth, pred)) / (len(truth) - sum(truth))
        assert recall >= 0.85, f'{name}: recall {recall:.0%}'
        assert dropped >= 0.85, f'{name}: dropped non-political {dropped:.0%}'
