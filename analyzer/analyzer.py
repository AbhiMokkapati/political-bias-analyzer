import sys
import requests
import time
import json
import pandas as pd
import numpy as np
import re
import os
from transformers import pipeline
from typing import Dict, List, Optional
from dotenv import load_dotenv
import warnings
from datetime import datetime
from relevance import assess_relevance
warnings.filterwarnings('ignore')

# On Windows, stdout defaults to the legacy console codepage (not UTF-8) when
# redirected to a file/pipe, which crashes on the checkmark/emoji characters
# used throughout this script's logging. Force UTF-8 explicitly.
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

# `requests` has no default timeout, so a stalled connection (an upstream API
# hiccup, a Render free-tier cold start) would hang the scheduled job for hours.
REQUEST_TIMEOUT_SECONDS = 30
# The backend may be cold-starting on a free plan; give the first sync more room.
SYNC_TIMEOUT_SECONDS = 90

# Shared .env lives at the repo root (also read by the backend/ Node server
# and the frontend), not inside analyzer/ - point dotenv at it explicitly so
# this works regardless of the process's cwd.
load_dotenv(os.path.join(SCRIPT_DIR, '..', '.env'))

class GNewsCollector:
    """
    Fetches articles from GNews API
    """
    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://gnews.io/api/v4"
    
    def search_articles(self, query: str = "politics", lang: str = "en", 
                       max_results: int = 10, from_date: str = None, 
                       to_date: str = None) -> List[Dict]:
        """
        Search for articles using GNews API
        """
        url = f"{self.base_url}/search"
        params = {
            "q": query,
            "lang": lang,
            "max": max_results,
            "apikey": self.api_key
        }
        
        if from_date:
            params["from"] = from_date
        if to_date:
            params["to"] = to_date
        
        try:
            response = requests.get(url, params=params, timeout=REQUEST_TIMEOUT_SECONDS)
            if response.status_code == 200:
                data = response.json()
                print(f"✓ Fetched {len(data.get('articles', []))} articles for '{query}'")
                return data.get('articles', [])
            else:
                print(f"✗ Error: {response.status_code} - {response.text}")
                return []
        except Exception as e:
            print(f"✗ Exception: {e}")
            return []
    
    def get_top_headlines(self, category: str = "general", lang: str = "en",
                         max_results: int = 10, country: str = "us") -> List[Dict]:
        """
        Get top headlines from GNews API
        """
        url = f"{self.base_url}/top-headlines"
        params = {
            "category": category,
            "lang": lang,
            "country": country,
            "max": max_results,
            "apikey": self.api_key
        }
        
        try:
            response = requests.get(url, params=params, timeout=REQUEST_TIMEOUT_SECONDS)
            if response.status_code == 200:
                data = response.json()
                print(f"✓ Fetched {len(data.get('articles', []))} headlines in '{category}'")
                return data.get('articles', [])
            else:
                print(f"✗ Error: {response.status_code}")
                return []
        except Exception as e:
            print(f"✗ Exception: {e}")
            return []
    
    def collect_multiple_queries(self, queries: List[str], max_per_query: int = 10) -> List[Dict]:
        """
        Collect articles for multiple search queries
        """
        all_articles = []
        for query in queries:
            articles = self.search_articles(query, max_results=max_per_query)
            all_articles.extend(articles)
            time.sleep(1)  # Rate limiting

        return all_articles


POLITICAL_SECTIONS = {
    'politics', 'us', 'u.s.', 'washington', 'world', 'opinion',
    'upshot', 'elections'
}


class NYTArchiveCollector:
    """
    Fetches articles from the NYT Archive API (https://api.nytimes.com/svc/archive/v1/{year}/{month}.json).
    Unlike GNews/Guardian this isn't query-based - it returns every article NYT
    published that month, so results are filtered client-side to political
    sections. NYT enforces ~5 requests/minute across its APIs, so calls are
    throttled between months.
    """
    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://api.nytimes.com/svc/archive/v1"

    def get_archive(self, year: int, month: int) -> List[Dict]:
        url = f"{self.base_url}/{year}/{month}.json"
        try:
            response = requests.get(url, params={"api-key": self.api_key}, timeout=REQUEST_TIMEOUT_SECONDS)
            if response.status_code == 200:
                docs = response.json().get('response', {}).get('docs', [])
                print(f"✓ Fetched {len(docs)} NYT articles for {year}-{month:02d}")
                return docs
            else:
                print(f"✗ NYT Archive error: {response.status_code} - {response.text[:200]}")
                return []
        except Exception as e:
            print(f"✗ NYT Archive exception: {e}")
            return []

    def get_recent_political_articles(self, months_back: int = 1) -> List[Dict]:
        """
        Pull the archive for the most recently *completed* month plus
        `months_back` further prior months, keep only articles in political
        sections, and map them into the same shape used elsewhere in the
        pipeline (title/description/content/url/...).

        NYT only publishes the archive file once a month is over, so the
        current in-progress month 403s - start from last month instead.
        """
        last_completed_month = datetime.now().replace(day=1) - pd.DateOffset(months=1)
        docs = []
        for i in range(months_back + 1):
            month_date = last_completed_month - pd.DateOffset(months=i)
            docs.extend(self.get_archive(int(month_date.year), int(month_date.month)))
            if i < months_back:
                time.sleep(6)  # stay well under NYT's ~5 req/min limit

        political_docs = [d for d in docs if (d.get('section_name') or '').lower() in POLITICAL_SECTIONS]
        print(f"✓ {len(political_docs)}/{len(docs)} NYT articles were in political sections")
        return [self._to_common_shape(d) for d in political_docs]

    @staticmethod
    def _to_common_shape(doc: Dict) -> Dict:
        multimedia = doc.get('multimedia') or []
        image = ''
        if isinstance(multimedia, dict):
            image = multimedia.get('default', {}).get('url', '') if multimedia else ''
        elif isinstance(multimedia, list) and multimedia:
            image = multimedia[0].get('url', '')

        # Archive API doesn't return full body text - combine every text
        # fragment it does give us (abstract/lede/snippet) to maximize signal.
        content_parts = [doc.get('abstract', ''), doc.get('lead_paragraph', ''), doc.get('snippet', '')]

        return {
            'title': (doc.get('headline') or {}).get('main', ''),
            'description': doc.get('abstract', ''),
            'content': " ".join(p for p in content_parts if p),
            'url': doc.get('web_url', ''),
            'source': {'name': 'The New York Times', 'url': 'https://www.nytimes.com'},
            'publishedAt': doc.get('pub_date', ''),
            'image': image
        }


class GuardianCollector:
    """
    Fetches articles from The Guardian's Open Platform Content API
    (https://content.guardianapis.com). Free, non-commercial tier: 5,000
    calls/day, 12/sec. Unlike GNews and the NYT Archive API this returns the
    full article body via show-fields=body, which gives the bias/sentiment
    models much more text to work with.
    """
    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://content.guardianapis.com"

    def search_articles(self, query: str = "politics", section: str = "politics",
                       page_size: int = 20, page: int = 1) -> List[Dict]:
        url = f"{self.base_url}/search"
        params = {
            "q": query,
            "section": section,
            "page-size": page_size,
            "page": page,
            "order-by": "newest",
            "show-fields": "headline,trailText,body,thumbnail,byline",
            "api-key": self.api_key
        }

        try:
            response = requests.get(url, params=params, timeout=REQUEST_TIMEOUT_SECONDS)
            if response.status_code == 200:
                results = response.json().get('response', {}).get('results', [])
                print(f"✓ Fetched {len(results)} Guardian articles for '{query}'")
                return [self._to_common_shape(r) for r in results]
            else:
                print(f"✗ Guardian error: {response.status_code} - {response.text[:200]}")
                return []
        except Exception as e:
            print(f"✗ Guardian exception: {e}")
            return []

    def collect_multiple_queries(self, queries: List[str], max_per_query: int = 10) -> List[Dict]:
        all_articles = []
        for query in queries:
            all_articles.extend(self.search_articles(query, page_size=max_per_query))
            time.sleep(0.5)  # well under the 12 req/sec limit
        return all_articles

    @staticmethod
    def _strip_html(html: str) -> str:
        if not html:
            return ''
        text = re.sub(r'<[^>]+>', ' ', html)
        return re.sub(r'\s+', ' ', text).strip()

    @classmethod
    def _to_common_shape(cls, result: Dict) -> Dict:
        fields = result.get('fields') or {}
        return {
            'title': fields.get('headline', result.get('webTitle', '')),
            'description': fields.get('trailText', ''),
            'content': cls._strip_html(fields.get('body', '')),
            'url': result.get('webUrl', ''),
            'source': {'name': 'The Guardian', 'url': 'https://www.theguardian.com'},
            'publishedAt': result.get('webPublicationDate', ''),
            'image': fields.get('thumbnail', '')
        }


# Boilerplate description snippets that GNews/aggregators attach to articles
# instead of a real summary. These carry no signal and pollute analysis.
BOILERPLATE_DESCRIPTIONS = [
    "us news is a recognized leader",
    "subscribe to continue reading",
    "sign up for our newsletter",
    "click here to read more",
]

GNEWS_TRUNCATION_RE = re.compile(r'\s*\[\+?\d+\s*chars?\]\s*$', re.IGNORECASE)
WHITESPACE_RE = re.compile(r'\s+')


def clean_article_text(text: Optional[str]) -> str:
    """Strip GNews truncation artifacts (e.g. '... [1234 chars]') and normalize whitespace."""
    if not text:
        return ''
    text = GNEWS_TRUNCATION_RE.sub('', text)
    text = WHITESPACE_RE.sub(' ', text).strip()
    return text


# Every source is scored on the same leading window of text. Sources differ
# wildly in how much text their API returns (Guardian: full body, ~1,700 words;
# NYT/GNews: ~50-65 word snippets), and regex pattern hits grow with length, so
# scoring whatever each API happens to hand back made "source lean" partly a
# measure of text length rather than of the source.
SCORING_WORD_CAP = 80
SENTENCE_SPLIT_RE = re.compile(r'(?<=[.!?])\s+')


def build_scoring_text(title: Optional[str], description: Optional[str], content: Optional[str],
                       word_cap: int = SCORING_WORD_CAP) -> str:
    """
    Build the text used for sentiment + bias scoring: title, description, then
    content, with repeated sentences dropped (the NYT mapper emits the abstract
    in both `description` and `content`, which double-counted its matches),
    truncated to `word_cap` words so every source is scored on a comparable window.
    """
    seen = set()
    words: List[str] = []
    for part in (title, clean_article_text(description), clean_article_text(content)):
        if not part:
            continue
        for sentence in SENTENCE_SPLIT_RE.split(part):
            key = WHITESPACE_RE.sub(' ', sentence).strip().lower()
            if not key or key in seen:
                continue
            seen.add(key)
            words.extend(sentence.split())
            if len(words) >= word_cap:
                return ' '.join(words[:word_cap])
    return ' '.join(words)


def is_low_quality_article(article: Dict, min_words: int = 25) -> Optional[str]:
    """
    Returns a reason string if the article should be filtered out, else None.
    Filters out articles that are too short, missing a title, or built from
    generic syndication boilerplate rather than real article text.
    """
    title = (article.get('title') or '').strip()
    if not title or title.lower() in ('[removed]', 'removed'):
        return 'missing/removed title'

    description = clean_article_text(article.get('description'))
    content = clean_article_text(article.get('content'))

    combined = f"{title} {description} {content}".lower()
    if any(snippet in combined for snippet in BOILERPLATE_DESCRIPTIONS) and len(content.split()) < min_words:
        return 'boilerplate description with no real content'

    word_count = len((description + ' ' + content).split())
    if word_count < min_words:
        return f'too little content ({word_count} words)'

    if not article.get('source', {}).get('name'):
        return 'missing source'

    return None


def deduplicate_articles(articles: List[Dict]) -> List[Dict]:
    """Remove duplicate articles by URL, then by normalized title (aggregators often
    republish the same wire story under multiple URLs)."""
    seen_urls = set()
    seen_titles = set()
    deduped = []
    for article in articles:
        url = article.get('url')
        title_key = WHITESPACE_RE.sub(' ', (article.get('title') or '').strip().lower())

        if url and url in seen_urls:
            continue
        if title_key and title_key in seen_titles:
            continue

        if url:
            seen_urls.add(url)
        if title_key:
            seen_titles.add(title_key)
        deduped.append(article)

    return deduped


class PoliticalBiasAnalyzer:
    """
    Analyzes political bias and sentiment in news articles
    """
    def __init__(self):
        print("Loading sentiment analysis model...")
        # `top_k=None` is the modern replacement for the deprecated
        # `return_all_scores=True` - it returns scores for every class instead
        # of just the top one. Older `transformers` versions warn but still
        # accept `top_k`, so this works across the supported version range.
        self.sentiment_analyzer = pipeline(
            "sentiment-analysis",
            model="cardiffnlp/twitter-roberta-base-sentiment-latest",
            top_k=None
        )
        
        # Enhanced political bias patterns with more subtle indicators
        self.bias_patterns = {
            'liberal_positive': [
                r'\b(?:progressive|reform|social justice|equality|inclusive|diverse|diversity)\b',
                r'\b(?:climate action|green energy|renewable|climate change|environmental protection)\b',
                r'\b(?:healthcare for all|universal healthcare|public option|affordable care)\b',
                r'\b(?:education funding|teacher support|student debt|free college)\b',
                r'\b(?:immigrant rights|pathway to citizenship|sanctuary|dreamers)\b',
                r'\b(?:gun control|gun safety|assault weapon ban|common sense gun laws)\b',
                r'\b(?:voting rights|expand access|protect democracy|fair elections)\b',
                r'\b(?:minimum wage|living wage|worker rights|union|labor rights)\b',
                r'\b(?:LGBTQ rights|marriage equality|trans rights|gender equality)\b',
                r'\b(?:criminal justice reform|police reform|end mass incarceration)\b',
                # Subtle framings
                r'\b(?:protections for|safeguard|ensure access|expand coverage)\b',
                r'\b(?:advocates say|activists argue|progressives point out)\b',
                r'\b(?:breakthrough|historic|landmark|groundbreaking)\b.{0,50}(?:rights|equality|justice)',
            ],
            'liberal_negative': [
                r'\b(?:conservative extremism|right-wing extremism|republican obstruction|GOP blocks)\b',
                r'\b(?:corporate greed|tax breaks for rich|wealth inequality|billionaire class)\b',
                r'\b(?:climate denial|fossil fuel lobby|oil industry)\b',
                r'\b(?:voter suppression|gerrymandering|restrict voting|disenfranchise)\b',
                r'\b(?:discrimination|systemic racism|inequality|injustice)\b',
                # Subtle negative framings
                r'\b(?:critics|opponents)\b.{0,50}(?:conservative|republican|GOP)',
                r'\b(?:rollback|dismantle|undermine|threaten)\b.{0,50}(?:protections|rights|access)',
            ],
            'conservative_positive': [
                r'\b(?:traditional values|family values|constitutional rights|founding fathers)\b',
                r'\b(?:free market|capitalism|economic growth|job creation|small business)\b',
                r'\b(?:law and order|border security|strong defense|national security)\b',
                r'\b(?:fiscal responsibility|balanced budget|lower taxes|tax cuts|tax relief)\b',
                r'\b(?:second amendment|gun rights|self-defense|right to bear arms)\b',
                r'\b(?:religious freedom|faith-based|christian values|religious liberty)\b',
                r'\b(?:school choice|parental rights|education freedom)\b',
                r'\b(?:energy independence|domestic production|american energy)\b',
                r'\b(?:personal responsibility|individual liberty|limited government)\b',
                r'\b(?:pro-life|unborn|sanctity of life)\b',
                # Subtle framings
                r'\b(?:restore|protect|preserve|uphold)\b.{0,50}(?:tradition|heritage|values)',
                r'\b(?:conservatives argue|republicans say|GOP points out)\b',
                r'\b(?:prosperity|freedom|liberty|independence)\b.{0,50}(?:economic|personal)',
            ],
            'conservative_negative': [
                r'\b(?:liberal agenda|socialist|socialism|communist|marxist|radical left)\b',
                r'\b(?:progressive extremism|woke|cancel culture|political correctness)\b',
                r'\b(?:big government|government overreach|wasteful spending|bureaucracy)\b',
                r'\b(?:open borders|illegal immigration|sanctuary cities|amnesty)\b',
                r'\b(?:defund police|soft on crime|lawlessness)\b',
                r'\b(?:tax and spend|government dependency|welfare state)\b',
                # Subtle negative framings
                r'\b(?:critics|opponents)\b.{0,50}(?:liberal|democrat|progressive)',
                r'\b(?:burden|mandate|impose|force)\b.{0,50}(?:regulation|tax|restriction)',
            ],
            'neutral_indicators': [
                r'\b(?:according to data|statistics show|research indicates)\b',
                r'\b(?:bipartisan|across party lines|both parties)\b',
            ]
        }
        
        self.compiled_patterns = {}
        for category, patterns in self.bias_patterns.items():
            self.compiled_patterns[category] = [re.compile(p, re.IGNORECASE) for p in patterns]
    
    def analyze_sentiment(self, text: str) -> Dict:
        """Analyze sentiment of text"""
        if not text or pd.isna(text) or len(text.strip()) < 10:
            return {
                'overall': 'neutral',
                'confidence': 0.33,
                'positive': 0.33,
                'negative': 0.33,
                'neutral': 0.33
            }
        
        try:
            # The model has a hard 512-token limit. Instead of only looking at the
            # first 512 characters (which is often just the headline + boilerplate
            # lede), sample a couple of chunks across the article and average their
            # scores so bias/sentiment reflects more of the actual content.
            chunk_size = 512
            chunks = [text[i:i + chunk_size] for i in range(0, min(len(text), chunk_size * 3), chunk_size)]
            chunks = [c for c in chunks if len(c.strip()) >= 10]
            if not chunks:
                chunks = [text[:chunk_size]]

            aggregate = {'positive': 0.0, 'negative': 0.0, 'neutral': 0.0}
            for chunk in chunks:
                results = self.sentiment_analyzer(chunk)
                for result in results[0]:
                    label = result['label'].lower()
                    if 'positive' in label:
                        aggregate['positive'] += result['score']
                    elif 'negative' in label:
                        aggregate['negative'] += result['score']
                    elif 'neutral' in label:
                        aggregate['neutral'] += result['score']

            sentiment_scores = {k: v / len(chunks) for k, v in aggregate.items()}

            # The underlying model is Twitter-trained, and applied to hard news it
            # over-calls "negative" on merely conflict-framed but factual reporting
            # (e.g. "Senate blocks bill") - plurality voting alone flips borderline
            # cases (negative barely edging out neutral) into 'negative'. Require a
            # real margin over neutral before overriding it; ties stay neutral.
            SENTIMENT_MARGIN = 0.1
            positive, negative, neutral = sentiment_scores['positive'], sentiment_scores['negative'], sentiment_scores['neutral']
            if positive - neutral >= SENTIMENT_MARGIN and positive >= negative:
                overall = 'positive'
            elif negative - neutral >= SENTIMENT_MARGIN and negative >= positive:
                overall = 'negative'
            else:
                overall = 'neutral'

            return {
                'overall': overall,
                'confidence': sentiment_scores[overall],
                **sentiment_scores
            }
        except Exception as e:
            print(f"Sentiment analysis error: {e}")
            return {
                'overall': 'neutral',
                'confidence': 0.33,
                'positive': 0.33,
                'negative': 0.33,
                'neutral': 0.33
            }
    
    def detect_political_bias(self, text: str) -> Dict:
        """Detect political bias using regex patterns with balanced scoring"""
        if not text or pd.isna(text) or len(text.strip()) < 10:
            return {
                'direction': 'unknown',
                'strength': 0.0,
                'liberalScore': 0,
                'conservativeScore': 0,
                'neutralScore': 0,
                'indicators': 0
            }
        
        bias_scores = {
            'liberal_positive': 0,
            'liberal_negative': 0,
            'conservative_positive': 0,
            'conservative_negative': 0,
            'neutral_indicators': 0
        }
        
        for category, patterns in self.compiled_patterns.items():
            for pattern in patterns:
                matches = pattern.findall(text)
                bias_scores[category] += len(matches)

        # Normalize by article length so a very long article isn't automatically
        # scored as "more biased" than a short one purely from having more text to
        # match patterns against. Articles under 200 words aren't penalized further
        # (they already went through a minimum-length quality filter) - only the
        # excess length beyond that baseline is discounted, preserving the tuned
        # thresholds below for typical short/medium articles.
        word_count = len(text.split())
        density_factor = max(word_count, 200) / 200

        # `liberal_negative`/`conservative_negative` are attack-language patterns
        # (e.g. "GOP blocks", "radical left") - language a liberal-leaning source
        # uses to criticize conservatives, and vice versa. That's evidence FOR the
        # attacking side's lean, so it's added to that side's score. (Previously
        # this subtracted from the *opposite* side instead, which let clearly
        # partisan attack rhetoric drag both scores negative and fall through to
        # the "neutral" branches below instead of being classified.)
        raw_liberal_score = bias_scores['liberal_positive'] + bias_scores['liberal_negative']
        raw_conservative_score = bias_scores['conservative_positive'] + bias_scores['conservative_negative']

        liberal_score = raw_liberal_score / density_factor
        conservative_score = raw_conservative_score / density_factor
        neutral_score = bias_scores['neutral_indicators'] / density_factor

        # BALANCED: Moderate reduction of neutral weight (was 70%, now 50%)
        bias_indicator_count = abs(liberal_score) + abs(conservative_score)

        # If there are bias indicators, reduce neutral weight moderately
        if bias_indicator_count > 0:
            neutral_score = neutral_score * 0.5  # 50% reduction instead of 70%

        total_bias = abs(liberal_score) + abs(conservative_score) + neutral_score
        
        # IMPROVED: Better logic for classification
        if total_bias == 0:
            # No indicators found - mark as neutral (not unknown)
            bias_direction = 'neutral'
            bias_strength = 0.0
        elif bias_indicator_count == 0:
            # Only neutral indicators found
            bias_direction = 'neutral'
            bias_strength = 0.4
        elif abs(liberal_score - conservative_score) <= 1 and neutral_score > bias_indicator_count:
            # Very close scores AND high neutral content
            bias_direction = 'neutral'
            bias_strength = 0.5
        elif liberal_score > conservative_score and liberal_score > 0:
            bias_direction = 'liberal'
            # Strength based on how much liberal exceeds conservative
            margin = liberal_score - conservative_score
            bias_strength = min(0.3 + (margin * 0.15), 1.0)  # Start at 0.3, increase with margin
        elif conservative_score > liberal_score and conservative_score > 0:
            bias_direction = 'conservative'
            margin = conservative_score - liberal_score
            bias_strength = min(0.3 + (margin * 0.15), 1.0)
        else:
            # Equal scores (including both zero after the neutral-weight branches above)
            bias_direction = 'neutral'
            bias_strength = 0.5
        
        return {
            'direction': bias_direction,
            'strength': round(bias_strength, 3),
            'liberalScore': round(liberal_score, 2),
            'conservativeScore': round(conservative_score, 2),
            'neutralScore': round(neutral_score, 2),
            'indicators': round(total_bias, 2)
        }
    
    def analyze_article(self, article: Dict) -> Dict:
        """
        Analyze a single article from GNews with enhanced bias detection
        """
        # Same leading window of title/description/content for every source (see
        # build_scoring_text). GNews truncation artifacts like "... [1234 chars]"
        # are stripped inside it.
        combined_text = build_scoring_text(
            article.get('title'), article.get('description'), article.get('content')
        )

        sentiment = self.analyze_sentiment(combined_text)
        bias = self.detect_political_bias(combined_text)
        
        return {
            'title': article.get('title', ''),
            'description': article.get('description', ''),
            'content': article.get('content', ''),
            'url': article.get('url', ''),
            'source': {
                'name': article.get('source', {}).get('name', 'Unknown'),
                'url': article.get('source', {}).get('url', '')
            },
            'publishedAt': article.get('publishedAt', ''),
            'image': article.get('image', ''),
            'sentiment': sentiment,
            'bias': bias
        }


class BackendSync:
    """
    Syncs analyzed articles to the backend API
    """
    def __init__(self, backend_url: str = "http://localhost:3001", api_key: Optional[str] = None):
        self.backend_url = (backend_url or "http://localhost:3001").strip().rstrip('/')
        self.api_key = api_key

    def send_article(self, article_data: Dict) -> bool:
        """
        Send analyzed article to backend
        """
        try:
            headers = {'Content-Type': 'application/json'}
            if self.api_key:
                headers['x-api-key'] = self.api_key
            response = requests.post(
                f"{self.backend_url}/api/articles/analyzed",
                json=article_data,
                headers=headers,
                timeout=SYNC_TIMEOUT_SECONDS
            )
            
            if response.status_code == 201:
                print(f"✓ Synced: {article_data['title'][:50]}...")
                return True
            else:
                print(f"✗ Failed to sync: {response.status_code}")
                return False
        except Exception as e:
            print(f"✗ Sync error: {e}")
            return False
    
    def trigger_stats_update(self) -> bool:
        """
        Trigger stats aggregation on backend
        """
        try:
            response = requests.post(f"{self.backend_url}/api/stats/update", timeout=SYNC_TIMEOUT_SECONDS)
            if response.status_code != 200:
                print(f"✗ Stats update failed: {response.status_code}")
            return response.status_code == 200
        except Exception as e:
            print(f"✗ Stats update error: {e}")
            return False


def main():
    """
    Main workflow: fetch from GNews, analyze, and sync to backend
    """
    print("=" * 70)
    print("Political Bias Analysis - Multi-Source Edition")
    print("=" * 70)

    # Configuration from environment variables
    GNEWS_API_KEY = os.getenv('GNEWS_API_KEY')
    NYT_API_KEY = os.getenv('NYT_API_KEY')
    GUARDIAN_API_KEY = os.getenv('GUARDIAN_API_KEY')
    NYT_MONTHS_BACK = int(os.getenv('NYT_MONTHS_BACK', '0'))
    BACKEND_URL = os.getenv('BACKEND_URL', 'http://localhost:3001').strip().rstrip('/')
    INTERNAL_API_KEY = os.getenv('INTERNAL_API_KEY')

    if not GNEWS_API_KEY and not NYT_API_KEY and not GUARDIAN_API_KEY:
        print("❌ ERROR: no news source API keys found in environment variables!")
        print("Set at least one of GNEWS_API_KEY, NYT_API_KEY, GUARDIAN_API_KEY in .env")
        sys.exit(1)

    # Political topics to search (GNews + Guardian, which are query-based)
    SEARCH_QUERIES = [
        "politics",
        "election",
        "congress",
        "senate",
        "white house",
        "supreme court",
        "immigration",
        "climate change",
        "healthcare",
        "economy"
    ]

    # Categories for top headlines (GNews only)
    CATEGORIES = ["general", "nation", "world", "business"]

    articles = []

    print("\n[1/5] Fetching articles from all configured sources...")

    if GNEWS_API_KEY:
        print("\n-- GNews --")
        gnews = GNewsCollector(GNEWS_API_KEY)
        articles.extend(gnews.collect_multiple_queries(SEARCH_QUERIES, max_per_query=5))
        for category in CATEGORIES:
            articles.extend(gnews.get_top_headlines(category=category, max_results=10))
            time.sleep(1)
    else:
        print("\n-- GNews skipped (no GNEWS_API_KEY) --")

    if GUARDIAN_API_KEY:
        print("\n-- The Guardian --")
        guardian = GuardianCollector(GUARDIAN_API_KEY)
        articles.extend(guardian.collect_multiple_queries(SEARCH_QUERIES, max_per_query=10))
    else:
        print("\n-- Guardian skipped (no GUARDIAN_API_KEY) --")

    if NYT_API_KEY:
        print("\n-- NYT Archive --")
        nyt = NYTArchiveCollector(NYT_API_KEY)
        articles.extend(nyt.get_recent_political_articles(months_back=NYT_MONTHS_BACK))
    else:
        print("\n-- NYT Archive skipped (no NYT_API_KEY) --")

    print(f"\nTotal articles collected: {len(articles)}")

    if len(articles) == 0:
        print("No articles fetched from any source (quota exhausted or APIs down?). Exiting with failure...")
        sys.exit(1)

    print("\n[2/5] Filtering out duplicates and low-quality articles...")
    articles = deduplicate_articles(articles)
    print(f"After dedup: {len(articles)} articles")

    kept_articles = []
    skip_reasons = {}
    for article in articles:
        reason = is_low_quality_article(article)
        if reason:
            skip_reasons[reason.split(' (')[0]] = skip_reasons.get(reason.split(' (')[0], 0) + 1
        else:
            kept_articles.append(article)

    skipped_count = len(articles) - len(kept_articles)
    print(f"Kept {len(kept_articles)} articles, skipped {skipped_count} low-quality articles")
    for reason, count in skip_reasons.items():
        print(f"  - {reason}: {count}")

    articles = kept_articles

    if len(articles) == 0:
        print("No usable articles after filtering. Exiting...")
        return

    # Broad queries ("economy", "healthcare") also pull in sports, entertainment and
    # product news. Drop those before the per-run cap so political articles get the
    # analysis slots, and so they don't dilute the political-lean figures.
    if os.getenv('RELEVANCE_FILTER', '1') != '0':
        political_articles, dropped = [], []
        for article in articles:
            scoring_text = build_scoring_text(article.get('title'), article.get('description'), article.get('content'))
            if assess_relevance(article.get('title') or '', scoring_text)['political']:
                political_articles.append(article)
            else:
                dropped.append(article)
        print(f"Relevance filter: kept {len(political_articles)} political articles, dropped {len(dropped)} non-political")
        for article in dropped[:5]:
            print(f"  - dropped: {(article.get('title') or '')[:90]}")
        if not political_articles:
            print("No politically relevant articles in this run.")
            if len(articles) >= 20:
                # With this many candidates, zero political ones means the filter or a source is broken.
                sys.exit(1)
            return
        articles = political_articles

    # The NYT Archive API in particular can return thousands of articles for a
    # single month, and sentiment analysis is the slow, CPU-bound step of this
    # pipeline. Cap how many get analyzed per run, keeping the most recent.
    MAX_ARTICLES_PER_RUN = int(os.getenv('MAX_ARTICLES_PER_RUN', '150'))
    if len(articles) > MAX_ARTICLES_PER_RUN:
        articles.sort(key=lambda a: a.get('publishedAt') or '', reverse=True)
        print(f"Capping to the {MAX_ARTICLES_PER_RUN} most recent articles (of {len(articles)})")
        articles = articles[:MAX_ARTICLES_PER_RUN]

    print("\n[3/5] Analyzing articles...")
    analyzer = PoliticalBiasAnalyzer()
    analyzed_articles = []

    for idx, article in enumerate(articles, 1):
        print(f"Analyzing {idx}/{len(articles)}...")
        analyzed = analyzer.analyze_article(article)
        analyzed_articles.append(analyzed)

    print(f"\n[4/5] Syncing to backend at {BACKEND_URL}...")
    backend = BackendSync(BACKEND_URL, api_key=INTERNAL_API_KEY)
    
    success_count = 0
    for article in analyzed_articles:
        if backend.send_article(article):
            success_count += 1
        time.sleep(0.1)  # Rate limiting
    
    print(f"\nSuccessfully synced {success_count}/{len(analyzed_articles)} articles")
    if success_count == 0:
        # Nothing reached the backend (wrong BACKEND_URL / INTERNAL_API_KEY,
        # backend down). Fail loudly so the scheduled run shows red.
        print("❌ No articles were synced to the backend - exiting with failure.")
        sys.exit(1)

    print("\n[5/5] Updating statistics...")
    backend.trigger_stats_update()
    
    # Summary
    print("\n" + "=" * 70)
    print("ANALYSIS SUMMARY")
    print("=" * 70)
    
    df = pd.DataFrame(analyzed_articles)
    
    print("\n📊 Sentiment Distribution:")
    print(df['sentiment'].apply(lambda x: x['overall']).value_counts())
    
    print("\n🎯 Political Bias Distribution:")
    print(df['bias'].apply(lambda x: x['direction']).value_counts())
    
    print("\n📰 Articles by Source:")
    print(df['source'].apply(lambda x: x['name']).value_counts().head(10))
    
    # Save to CSV for backup (next to this script, regardless of cwd)
    csv_path = os.path.join(SCRIPT_DIR, 'gnews_analysis_results.csv')
    df.to_csv(csv_path, index=False)
    print(f"\n✅ Analysis complete! Results saved to {csv_path}")
    print(f"🌐 View dashboard at {BACKEND_URL}")


if __name__ == "__main__":
    main()