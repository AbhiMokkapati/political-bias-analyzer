"""Political-relevance filter.

The pipeline pulls from broad news queries ("economy", "healthcare", ...), so a
large share of what arrives is not political at all (sports, music, product
launches). Scoring those for political lean is meaningless, and they also use up
the per-run analysis cap that should go to political articles.

This is a deliberately simple, deterministic keyword scorer: free, instant, no
model download, and easy to inspect. Each distinct term found in the title or
opening text adds its weight; an article is "political" at SCORE_THRESHOLD.
Evaluate changes with analyzer/tools/evaluate_relevance.py before editing the lists.
"""
import re
from typing import Dict, List, Tuple

# Distinct-term weights. Strong terms are rarely used outside politics/government;
# weak terms are common in politics but also in business and general news.
STRONG_TERMS: List[str] = [
    # institutions and offices
    r'white house', r'congress(?:ional|man|woman|people)?', r'senate', r'senators?',
    r'house (?:republicans|democrats)', r'house of representatives', r'supreme court',
    r'justice department', r'department of justice', r'state department', r'pentagon',
    r'parliament(?:ary)?', r'prime minister', r'chancellor', r'attorney general',
    r'speaker of the house', r'lawmakers?', r'legislators?', r'legislature', r'legislation',
    # parties and movements
    r'republicans?', r'democrats?', r'democratic party', r'maga', r'tories', r'tory',
    r'labou?r party', r'conservative party', r'liberal democrats', r'green party',
    r'socialists?', r'populist', r'far[- ]right', r'far[- ]left',
    # leaders (evergreen, high-volume)
    r'trump', r'biden', r'obama', r'netanyahu', r'putin', r'zelensky',
    # elections and process
    r'elections?', r'electoral', r'midterms?', r'ballots?', r'voters?', r'voting', r'referendum',
    r'redistricting', r'gerrymander\w*', r'impeach\w*', r'filibuster', r'veto(?:es|ed)?',
    r'bipartisan', r'partisan', r'campaign trail', r'constitutional',
    # policy topics
    r'immigration', r'immigrants?', r'deport\w*', r'asylum', r'border security', r'sanctions',
    r'tariffs?', r'diplomacy', r'diplomats?', r'foreign policy', r'geopolit\w*', r'treaty',
    r'abortion', r'civil rights', r'gun (?:control|rights|laws?)', r'second amendment',
    r'medicaid', r'medicare', r'obamacare', r'affordable care act', r'social security',
    r'public policy', r'political', r'politics', r'politicians?', r'government shutdown',
    # international affairs
    r'foreign (?:minister|ministers|secretary|affairs)', r'diplomatic', r'ambassadors?', r'embassy',
    r'security council', r'g7', r'g20', r'junta', r'coup', r'mutiny', r'regime',
]
WEAK_TERMS: List[str] = [
    r'government', r'administration', r'minister', r'ministry', r'policy', r'policies',
    r'president', r'governor', r'mayor', r'regulations?', r'regulators?', r'court',
    r'judge', r'ruling', r'lawsuit', r'war', r'military', r'protests?', r'protesters?',
    r'opposition', r'coalition', r'party', r'democracy', r'authorities', r'officials',
    r'budget', r'taxes', r'tax cuts?', r'union', r'law', r'laws', r'vote', r'votes',
    r'campaign', r'poll', r'polls', r'candidate', r'candidates', r'rally', r'nato',
    r'united nations', r'\bun\b', r'eu', r'european union', r'sovereignty',
    # policy areas that rarely appear outside public-affairs coverage
    r'climate change', r'climate policy', r'emissions', r'carbon', r'healthcare', r'health care',
    r'insurers?', r'welfare', r'pensions?', r'refugees?', r'ceasefire', r'truce', r'summit',
    r'nominee', r'prosecutors?', r'indict\w*', r'subsid(?:y|ies|ise|ize)', r'spending',
    r'reform', r'crackdown', r'lobby\w*',
]
# Case-sensitive acronyms ("ICE" would otherwise match frozen water, "GOP" is safe either way).
CASE_SENSITIVE_STRONG: List[str] = [r'GOP', r'DOJ', r'ICE', r'FBI', r'CIA', r'DHS', r'IRS', r'SCOTUS', r'AfD', r'BJP', r'TMC']

STRONG_WEIGHT = 2
WEAK_WEIGHT = 1
SCORE_THRESHOLD = 3
TITLE_BONUS = 1  # a strong term in the title is worth a little more

_flags = re.IGNORECASE
_STRONG = [re.compile(rf'\b(?:{t})\b', _flags) for t in STRONG_TERMS]
_WEAK = [re.compile(rf'\b(?:{t})\b' if not t.startswith(r'\b') else t, _flags) for t in WEAK_TERMS]
_CASE = [re.compile(rf'\b{t}\b') for t in CASE_SENSITIVE_STRONG]


def political_score(title: str, text: str) -> Tuple[int, List[str]]:
    """Returns (score, matched terms). `text` should be the scoring window (title included is fine)."""
    title = title or ''
    body = f'{title} {text or ""}'
    score, hits = 0, []
    for pattern in _STRONG:
        m = pattern.search(body)
        if m:
            score += STRONG_WEIGHT + (TITLE_BONUS if pattern.search(title) else 0)
            hits.append(m.group(0).lower())
    for pattern in _CASE:
        m = pattern.search(body)
        if m:
            score += STRONG_WEIGHT + (TITLE_BONUS if pattern.search(title) else 0)
            hits.append(m.group(0))
    for pattern in _WEAK:
        m = pattern.search(body)
        if m:
            score += WEAK_WEIGHT
            hits.append(m.group(0).lower())
    return score, hits


def assess_relevance(title: str, text: str) -> Dict:
    score, hits = political_score(title, text)
    return {'political': score >= SCORE_THRESHOLD, 'score': score, 'terms': hits[:8], 'method': 'keywords-v1'}
