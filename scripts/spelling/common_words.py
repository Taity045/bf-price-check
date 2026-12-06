#!/usr/bin/env python3
"""Rebuilds SRCH_COMMON in src/search.js: the everyday English words that the spelling fix (AB-43) would otherwise
change into a known product word ("start" -> "smart", "swaddle" -> "saddle", "right" -> "light", "place" -> "plate").

How: every English word in the wordfreq list (https://pypi.org/project/wordfreq/) with a Zipf frequency of 2.5 or
more (a word seen about 3 times in 10 million words or more) that srchFixWord would change today, plus EXTRA (shop
words that are rarer than that), minus EXCLUDE (misspellings and other spellings that we want fixed).
Real typos are much rarer than 2.5 ("samsng", "frige", "kettel" are 0), so they are still fixed.
Run after a change to SRCH_KNOWN:  pip install wordfreq && python3 scripts/spelling/common_words.py
"""
import re, sys
from pathlib import Path
import wordfreq

ZIPF = 2.5
EXTRA = "swaddle swaddles trowel roaster sandbag dowel dowels saute".split()
EXCLUDE = "phillips philipp adaptor moisturizer hennessey infact iwatch machina appel adopter hight".split()

src = Path(__file__).resolve().parents[2] / "src/search.js"
js = src.read_text()
known = set(re.search(r"const SRCH_KNOWN = new Set\(\(([\s\S]*?)\)\.split", js).group(1).replace('"', " ").replace("+", " ").split())
long_ = [k for k in known if len(k) >= 5]

def ed1(a, b):   # the same rule as srchEd1
    if a == b or abs(len(a) - len(b)) > 1: return False
    i = 0
    while i < len(a) and i < len(b) and a[i] == b[i]: i += 1
    if len(a) == len(b): return a[i + 1:] == b[i + 1:] or (i + 1 < len(a) and a[i] == b[i + 1] and a[i + 1] == b[i] and a[i + 2:] == b[i + 2:])
    return a[i + 1:] == b[i:] if len(a) > len(b) else a[i:] == b[i + 1:]

def changed(w):   # would srchFixWord change w (with no SRCH_COMMON)?
    if len(w) < 5 or not re.fullmatch("[a-z]+", w) or w in known: return False
    if (w.endswith("s") and w[:-1] in known) or (w.endswith("es") and w[:-2] in known): return False
    return len({k for k in long_ if ed1(w, k) and not k.startswith(w) and not w.startswith(k)}) == 1

words = set(EXTRA)
for w in wordfreq.iter_wordlist("en"):
    if wordfreq.zipf_frequency(w, "en") < ZIPF: break
    if changed(w): words.add(w)
words -= set(EXCLUDE)
words = sorted(words)
lines, line = [], ""
for w in words:
    if len(line) + len(w) + 1 > 110: lines.append(line); line = ""
    line += w + " "
lines.append(line)
block = "const SRCH_COMMON = new Set((" + "\n  + ".join(json for json in ['"' + l + '"' for l in lines]) + ').split(" ").filter(Boolean));'
new, n = re.subn(r"const SRCH_COMMON = new Set\(\([\s\S]*?\)\.split\(\" \"\)\.filter\(Boolean\)\);", lambda m: block, js)
if n != 1: sys.exit("SRCH_COMMON not found in src/search.js")
src.write_text(new)
print(f"SRCH_COMMON: {len(words)} words")
