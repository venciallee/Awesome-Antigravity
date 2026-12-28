#!/usr/bin/env python3
"""
AGY Ship Approvals Policy Engine, Custom Classifier Merger,
GitHub GraphQL Double-TOCTOU Guard, Commit-Checks Gate,
and Watch-Mode Shell / PATH / Never-Edit Safety Guards.

Zero external dependencies (Python 3.9+ stdlib only; built-in strict YAML
subset parser with optional PyYAML support).
"""
from __future__ import annotations

import copy
import json
import os
import re
import shlex
import tempfile
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple, Union


# ============================================================================
# 1. CONSTANTS & HARD LIMITS (explain.md:203, classifiers.md:261-275)
# ============================================================================

MAX_PATHS_PER_RULE = 256          # non-"!" patterns
MAX_OVERRIDES_PER_RULE = 16
MAX_OVERRIDES_PER_FILE = 128      # shared local overrides count once per using rule
MAX_RULES_PER_FILE = 512
MAX_LOCALS_PER_FILE = 512
MAX_LOCAL_CHAIN_DEPTH = 8
MAX_USE_NAMES = 8
MAX_SEAT_SETS = 8
MAX_RESOLUTION_SETS = 16
MAX_TEAMS_PER_LIST = 10
MAX_REPO_CLASSIFIERS_PER_FILE = 16
MAX_REPO_RUNS_PER_FILE = 32
MAX_PURPOSE_CHARS = 1000
MAX_CONDITION_CHARS = 4096
MAX_PAREN_DEPTH = 8
MAX_LIST_ENTRIES = 1024
MAX_POLICY_FILE_BYTES = 448 * 1024
MAX_PR_CHANGED_FILES = 2000       # >= 2000 -> Change too large to evaluate
MAX_POLICY_TREE_FILES = 64        # excluding root
MAX_POLICY_TREE_BYTES = 1024 * 1024
MIN_MAX_AGE_SECS = 60             # 1m
MAX_MAX_AGE_SECS = 83 * 86400     # 83d hard cap
AUTHOR_SEAT_MAX_AGE_SECS = 14 * 86400
FORK_APPROVE_COMMENT_MIN_DELAY_SECS = 10
DIFF_REUSE_MAX_PUSHES = 4
OPEN_FINDING_REUSE_MAX_PUSHES = 2

CLAUDE_RANK = {"approves": 0, "comments": 1, "blocks": 2}
SEVERITY_ORDER = {"none": 0, "minimal": 1, "low": 2, "medium": 3, "high": 4, "critical": 5}
DIFF_ORDER = {"trivial": 0, "same_intent": 1, "different": 2}
REVIEW_LEVEL_ORDER = {"quick": 0, "standard": 1, "deep": 2}

FILE_KEYS = {"version", "rules", "mode", "nested", "run", "locals"}
RULE_KEYS = {
    "purpose", "paths", "verdict", "if", "override", "advisory",
    "reuse", "findings", "use", "mode", "nested", "run",
}
OVERRIDE_KEYS = {"if", "verdict", "reuse", "findings", "purpose", "use"}
VERDICT_KEYS = {"claude", "agy", "seats", "max_age"}
SEAT_SET_KEYS = {"count", "from"}
RESOLUTION_SET_KEYS = {"if", "from"}
RULE_USE_COPY_KEYS = {"verdict", "override", "if", "paths", "reuse", "advisory", "findings"}
OVERRIDE_USE_COPY_KEYS = {"verdict", "findings"}

CLAUDE_APP_BOTS = {"claude", "claude-approvals"}


class PolicyError(ValueError):
    """Raised when a policy file or classifier definition is refused."""


class TriState(Enum):
    TRUE = "TRUE"
    FALSE = "FALSE"
    NO_RESULT = "NO_RESULT"
    RUNNING = "RUNNING"
    INDETERMINATE = "INDETERMINATE"


# ============================================================================
# 2. GLOB MATCHER (explain.md:181, org.md:16-28)
# ============================================================================

def _expand_braces(pattern: str) -> List[str]:
    """Expand unescaped {a,b} brace groups."""
    out = [""]
    i = 0
    n = len(pattern)
    while i < n:
        if pattern[i] == "\\" and i + 1 < n and pattern[i + 1] in "{}@![]":
            out = [s + pattern[i + 1] for s in out]
            i += 2
            continue
        if pattern[i] == "{":
            depth = 1
            j = i + 1
            parts: List[str] = []
            cur: List[str] = []
            while j < n and depth > 0:
                ch = pattern[j]
                if ch == "\\" and j + 1 < n:
                    cur.append(pattern[j:j + 2])
                    j += 2
                    continue
                if ch == "{":
                    depth += 1
                    cur.append(ch)
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        parts.append("".join(cur))
                    else:
                        cur.append(ch)
                elif ch == "," and depth == 1:
                    parts.append("".join(cur))
                    cur = []
                else:
                    cur.append(ch)
                j += 1
            if depth == 0 and len(parts) >= 1:
                expanded_parts: List[str] = []
                for p in parts:
                    expanded_parts.extend(_expand_braces(p))
                out = [s + ep for s in out for ep in expanded_parts]
                i = j
                continue
        out = [s + pattern[i] for s in out]
        i += 1
    return out


def _glob_to_regex(pat: str) -> re.Pattern[str]:
    """Translate a single Approvals glob pattern (after brace expansion) to regex."""
    i = 0
    n = len(pat)
    res: List[str] = ["^"]
    while i < n:
        if pat[i] == "\\" and i + 1 < n:
            res.append(re.escape(pat[i + 1]))
            i += 2
            continue
        if pat[i:i + 3] == "**/":
            res.append("(?:.+/)?")
            i += 3
            continue
        if pat[i:i + 3] == "/**":
            # dir/** also matches dir itself (symlink/submodule) per explain.md:181
            if i + 3 == n:
                res.append("(?:/.*)?")
                i += 3
                continue
            res.append("(?:/.*)?")
            i += 3
            continue
        if pat[i:i + 2] == "**":
            res.append(".*")
            i += 2
            continue
        if pat[i] == "*":
            res.append("[^/]*")
            i += 1
            continue
        if pat[i] == "?":
            res.append("[^/]")
            i += 1
            continue
        if pat[i] == "[":
            # Handle [[] literal '[' escape (explain.md:181)
            if pat[i:i + 3] == "[[]":
                res.append(r"\[")
                i += 3
                continue
            j = i + 1
            if j < n and pat[j] in ("!", "^"):
                j += 1
            if j < n and pat[j] == "]":
                j += 1
            while j < n and pat[j] != "]":
                j += 1
            if j < n:
                inner = pat[i + 1:j]
                if inner.startswith("!"):
                    inner = "^" + inner[1:]
                res.append("[" + inner + "]")
                i = j + 1
                continue
            res.append(r"\[")
            i += 1
            continue
        res.append(re.escape(pat[i]))
        i += 1
    res.append("$")
    return re.compile("".join(res))


def match_single_glob(pattern: str, rel_path: str) -> bool:
    for expanded in _expand_braces(pattern):
        if _glob_to_regex(expanded).match(rel_path):
            return True
    return False


def match_rule_paths(
    patterns: Sequence[str],
    repo_rel_path: str,
    policy_dir: str,
    repo_name: str,
    is_org_policy: bool,
) -> bool:
    """Evaluate positive and '!' exclusion patterns relative to policy_dir or org:."""
    # Compute path relative to policy_dir
    rel_path: Optional[str]
    if policy_dir in ("", "."):
        rel_path = repo_rel_path
    else:
        prefix = policy_dir.rstrip("/") + "/"
        if repo_rel_path == policy_dir.rstrip("/"):
            rel_path = ""
        elif repo_rel_path.startswith(prefix):
            rel_path = repo_rel_path[len(prefix):]
        else:
            rel_path = None

    def _match_one(raw_pat: str) -> bool:
        if raw_pat.startswith("org:"):
            if not is_org_policy:
                return False
            rest = raw_pat[4:]
            if rest == "**":
                return True
            if rest.startswith("**/"):
                return match_single_glob(rest, repo_rel_path)
            if "/" not in rest:
                raise PolicyError(f"org: pattern missing path segment: {raw_pat}")
            repo_glob, file_glob = rest.split("/", 1)
            # Only '*' wildcard allowed in repo name (org.md:28)
            repo_re = "^" + re.escape(repo_glob).replace(r"\*", "[^/]*") + "$"
            if not re.match(repo_re, repo_name):
                return False
            return match_single_glob(file_glob, repo_rel_path)
        if rel_path is None:
            return False
        return match_single_glob(raw_pat, rel_path)

    matched_pos = False
    for p in patterns:
        if p.startswith("!"):
            continue
        if _match_one(p):
            matched_pos = True
            break
    if not matched_pos:
        return False
    for p in patterns:
        if p.startswith("!") and _match_one(p[1:]):
            return False
    return True


def _canonical_builtin_name(name: str) -> str:
    """Normalize `agy/<builtin>` aliases to canonical `claude/<builtin>` names."""
    if name.startswith("agy/"):
        rest = name[4:]
        if rest.startswith(("code_review", "diff", "security")):
            return "claude/" + rest
    return name


def _lookup_classifier_outcome(
    outcomes: Dict[str, Any], base_call: str, base_name: str
) -> Any:
    """Look up classifier outcome accepting both `agy/` and `claude/` built-in prefixes."""
    candidates = [base_call, base_name]
    canon_call = _canonical_builtin_name(base_call)
    canon_name = _canonical_builtin_name(base_name)
    for c in (canon_call, canon_name):
        if c not in candidates:
            candidates.append(c)
        if c.startswith("claude/"):
            alt = "agy/" + c[7:]
            if alt not in candidates:
                candidates.append(alt)
    for key in candidates:
        if key in outcomes:
            return outcomes[key]
    return None


def is_protected_path(path: str, is_symlink: bool = False, is_submodule: bool = False) -> bool:
    """Guaranteed protected files (.agy-ship.yml, .claude/approvals.yml, classifiers, REVIEW.md, etc.)."""
    if is_symlink or is_submodule:
        return True
    norm = path.strip("/")
    parts = norm.split("/")
    base = parts[-1]
    if norm == "REVIEW.md":
        return True
    if base in (".gitattributes", ".gitmodules", ".agy-ship.yml", ".agy-ship.yaml"):
        return True
    for cfg_dir in (".claude", ".agy-ship"):
        if cfg_dir in parts:
            idx = parts.index(cfg_dir)
            tail = parts[idx + 1:]
            if tail and tail[0] in ("approvals.yml", "approvals.yaml"):
                return True
            if tail and tail[0] == "classifiers":
                return True
    return False


# ============================================================================
# 3. POLICY DATA MODEL & STRICT LOADER / VALIDATOR
# ============================================================================

@dataclass
class SeatSet:
    count: int
    from_spec: List[str]


@dataclass
class Verdict:
    claude: str                              # approves | comments | blocks
    seats: Optional[List[SeatSet]] = None    # None when blocks
    max_age_secs: Optional[int] = None


@dataclass
class ResolutionSet:
    from_spec: List[str]                     # ["nobody"] or people list
    if_expr: Optional[Union[bool, str]] = None


@dataclass
class Override:
    if_expr: Union[bool, str]
    verdict_patch: Optional[Dict[str, Any]] = None
    reuse: Any = None                        # None = untouched; "unset" = clear; dict/cond = replace
    findings: Any = None                     # None = untouched; "unset" = clear; parsed spec
    purpose: Optional[str] = None


@dataclass
class Rule:
    purpose: str
    paths: List[str]
    policy_dir: str
    is_org_policy: bool
    mode: str = "enforce"
    nested: str = "overwrite"
    run: str = "sequential"
    if_expr: Union[bool, str] = True
    verdict: Optional[Verdict] = None
    overrides: List[Override] = field(default_factory=list)
    advisory: List[str] = field(default_factory=list)
    reuse: Optional[Dict[str, Union[bool, str]]] = None
    findings_resolution: Any = None          # None | "nobody" | List[str] | List[ResolutionSet] | Dict[str, ...]
    rule_id: str = ""


@dataclass
class PolicyFile:
    path: str                                # e.g. ".claude/approvals.yml" or "pay/.claude/approvals.yml"
    directory: str                           # "" for root, "pay" for pay/.claude/approvals.yml
    is_org_policy: bool
    mode: str
    nested: str
    run: str
    locals_map: Dict[str, Any]
    rules: List[Rule]


def parse_duration_secs(val: Any) -> int:
    if not isinstance(val, str):
        raise PolicyError(f"max_age must be duration string like '7d', got {val!r}")
    m = re.fullmatch(r"([1-9][0-9]*)([smhd])", val)
    if not m:
        raise PolicyError(f"Invalid max_age duration: {val!r}")
    num = int(m.group(1))
    unit = {"s": 1, "m": 60, "h": 3600, "d": 86400}[m.group(2)]
    secs = num * unit
    if secs < MIN_MAX_AGE_SECS or secs > MAX_MAX_AGE_SECS:
        raise PolicyError(f"max_age {val!r} out of allowed range [1m, 83d]")
    return secs


def _strip_yaml_comment(line: str) -> str:
    """Strip unquoted '#' comments from a YAML line."""
    in_sq = False
    in_dq = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch == "\\" and in_dq and i + 1 < n:
            i += 2
            continue
        if ch == "'" and not in_dq:
            in_sq = not in_sq
        elif ch == '"' and not in_sq:
            in_dq = not in_dq
        elif ch == "#" and not in_sq and not in_dq and (i == 0 or line[i - 1].isspace()):
            return line[:i].rstrip()
        i += 1
    return line.rstrip()


def _split_yaml_flow(inner: str) -> List[str]:
    """Split top-level comma-separated items inside YAML [...] or {...}."""
    items: List[str] = []
    buf: List[str] = []
    depth = 0
    in_sq = False
    in_dq = False
    i = 0
    n = len(inner)
    while i < n:
        ch = inner[i]
        if ch == "\\" and in_dq and i + 1 < n:
            buf.append(ch)
            buf.append(inner[i + 1])
            i += 2
            continue
        if ch == "'" and not in_dq:
            in_sq = not in_sq
            buf.append(ch)
        elif ch == '"' and not in_sq:
            in_dq = not in_dq
            buf.append(ch)
        elif not in_sq and not in_dq:
            if ch in "[{":
                depth += 1
                buf.append(ch)
            elif ch in "]}":
                depth -= 1
                buf.append(ch)
            elif ch == "," and depth == 0:
                part = "".join(buf).strip()
                if part:
                    items.append(part)
                buf = []
            else:
                buf.append(ch)
        else:
            buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        items.append(tail)
    return items


def _find_yaml_kv_colon(text: str) -> int:
    """Find index of key/value separator ':' outside quotes and flow brackets, or -1."""
    in_sq = False
    in_dq = False
    depth = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and in_dq and i + 1 < n:
            i += 2
            continue
        if ch == "'" and not in_dq:
            in_sq = not in_sq
        elif ch == '"' and not in_sq:
            in_dq = not in_dq
        elif not in_sq and not in_dq:
            if ch in "[{":
                depth += 1
            elif ch in "]}":
                depth -= 1
            elif ch == ":" and depth == 0 and (i + 1 == n or text[i + 1].isspace()):
                return i
        i += 1
    return -1


def _parse_yaml_scalar(token: str) -> Any:
    """Parse a YAML scalar, flow sequence, or flow mapping (strict duplicate-key check)."""
    s = token.strip()
    if s == "" or s in ("null", "Null", "NULL", "~"):
        return None
    if s in ("true", "True", "TRUE"):
        return True
    if s in ("false", "False", "FALSE"):
        return False
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        return json.loads(s)
    if len(s) >= 2 and s[0] == "'" and s[-1] == "'":
        return s[1:-1].replace("''", "'")
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        return [_parse_yaml_scalar(p) for p in _split_yaml_flow(inner)]
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1].strip()
        if not inner:
            return {}
        out: Dict[str, Any] = {}
        for part in _split_yaml_flow(inner):
            cidx = _find_yaml_kv_colon(part)
            if cidx < 0:
                raise PolicyError(f"Invalid YAML flow mapping entry: {part!r}")
            k = _parse_yaml_scalar(part[:cidx].strip())
            if k in out:
                raise PolicyError(f"Duplicate key in YAML: {k!r}")
            out[k] = _parse_yaml_scalar(part[cidx + 1:].strip())
        return out
    if re.fullmatch(r"-?(?:0|[1-9][0-9]*)", s):
        return int(s)
    if re.fullmatch(r"-?(?:0|[1-9][0-9]*)\.[0-9]+", s):
        return float(s)
    return s


def _parse_strict_yaml_stdlib(text: str) -> Any:
    """Zero-dependency strict YAML 1.2 subset parser with duplicate-key rejection."""
    raw_lines = text.splitlines()
    # Keep (indent, stripped_text, raw_line) for non-blank/non-comment lines
    entries: List[Tuple[int, str, int]] = []
    for lineno, raw in enumerate(raw_lines):
        if "\t" in raw[:len(raw) - len(raw.lstrip(" \t"))]:
            raise PolicyError(f"Tabs are not allowed in YAML indentation (line {lineno + 1})")
        cleaned = _strip_yaml_comment(raw)
        if not cleaned.strip():
            continue
        indent = len(cleaned) - len(cleaned.lstrip(" "))
        entries.append((indent, cleaned[indent:], lineno))

    if not entries:
        return {}

    def _consume_block_scalar(start_raw_idx: int, parent_indent: int, style: str) -> Tuple[str, int]:
        """Collect indented lines for literal '|' or folded '>' block scalar."""
        block_lines: List[str] = []
        raw_i = start_raw_idx + 1
        block_indent: Optional[int] = None
        while raw_i < len(raw_lines):
            rl = raw_lines[raw_i]
            if rl.strip() == "":
                block_lines.append("")
                raw_i += 1
                continue
            ind = len(rl) - len(rl.lstrip(" "))
            if ind <= parent_indent:
                break
            if block_indent is None:
                block_indent = ind
            block_lines.append(rl[min(ind, block_indent):])
            raw_i += 1
        while block_lines and block_lines[-1] == "":
            block_lines.pop()
        if style.startswith(">"):
            # Fold single newlines into spaces, keep blank-line paragraph breaks
            out_parts: List[str] = []
            for idx_b, bl in enumerate(block_lines):
                if idx_b == 0:
                    out_parts.append(bl)
                elif bl == "":
                    out_parts.append("\n")
                elif block_lines[idx_b - 1] == "":
                    out_parts.append(bl)
                else:
                    out_parts.append(" " + bl)
            result = "".join(out_parts)
        else:
            result = "\n".join(block_lines)
        if not style.endswith("-"):
            result += "\n"
        return result, raw_i

    def _skip_entries_before_raw(idx: int, target_raw_line: int) -> int:
        while idx < len(entries) and entries[idx][2] < target_raw_line:
            idx += 1
        return idx

    def _parse_block(idx: int, min_indent: int) -> Tuple[Any, int]:
        if idx >= len(entries):
            return None, idx
        cur_indent, cur_text, _ = entries[idx]
        if cur_indent < min_indent:
            return None, idx
        if cur_text == "-" or cur_text.startswith("- "):
            return _parse_seq(idx, cur_indent)
        if _find_yaml_kv_colon(cur_text) >= 0:
            return _parse_map(idx, cur_indent)
        return _parse_yaml_scalar(cur_text), idx + 1

    def _parse_seq(idx: int, seq_indent: int) -> Tuple[List[Any], int]:
        out: List[Any] = []
        while idx < len(entries):
            ind, txt, raw_ln = entries[idx]
            if ind < seq_indent:
                break
            if ind > seq_indent or not (txt == "-" or txt.startswith("- ")):
                break
            rest = txt[1:].lstrip(" ") if txt.startswith("- ") else ""
            item_col = ind + 2
            if not rest:
                idx += 1
                val, idx = _parse_block(idx, ind + 1)
                out.append(val)
                continue
            if rest in ("|", "|-", ">", ">-"):
                val, next_raw = _consume_block_scalar(raw_ln, ind, rest)
                idx = _skip_entries_before_raw(idx + 1, next_raw)
                out.append(val)
                continue
            cidx = _find_yaml_kv_colon(rest)
            if cidx >= 0 and not rest.startswith(("{", "[", "'", '"')):
                # Inline mapping started on '- key: val' line
                k = _parse_yaml_scalar(rest[:cidx].strip())
                v_str = rest[cidx + 1:].strip()
                item_map: Dict[str, Any] = {}
                if v_str in ("|", "|-", ">", ">-"):
                    v_val, next_raw = _consume_block_scalar(raw_ln, item_col, v_str)
                    idx = _skip_entries_before_raw(idx + 1, next_raw)
                elif v_str == "":
                    idx += 1
                    v_val, idx = _parse_block(idx, item_col + 1)
                else:
                    v_val = _parse_yaml_scalar(v_str)
                    idx += 1
                item_map[k] = v_val
                # Parse additional sibling keys at item_col
                if idx < len(entries) and entries[idx][0] == item_col and not entries[idx][1].startswith("- "):
                    more, idx = _parse_map(idx, item_col)
                    for mk, mv in more.items():
                        if mk in item_map:
                            raise PolicyError(f"Duplicate key in YAML: {mk!r}")
                        item_map[mk] = mv
                out.append(item_map)
                continue
            out.append(_parse_yaml_scalar(rest))
            idx += 1
        return out, idx

    def _parse_map(idx: int, map_indent: int) -> Tuple[Dict[Any, Any], int]:
        out: Dict[Any, Any] = {}
        while idx < len(entries):
            ind, txt, raw_ln = entries[idx]
            if ind < map_indent:
                break
            if ind > map_indent:
                raise PolicyError(f"Unexpected YAML indentation at line {raw_ln + 1}: {txt!r}")
            if txt == "-" or txt.startswith("- "):
                break
            cidx = _find_yaml_kv_colon(txt)
            if cidx < 0:
                raise PolicyError(f"Expected YAML key: value at line {raw_ln + 1}: {txt!r}")
            k = _parse_yaml_scalar(txt[:cidx].strip())
            if k in out:
                raise PolicyError(f"Duplicate key in YAML: {k!r}")
            v_str = txt[cidx + 1:].strip()
            if v_str in ("|", "|-", ">", ">-"):
                val, next_raw = _consume_block_scalar(raw_ln, map_indent, v_str)
                idx = _skip_entries_before_raw(idx + 1, next_raw)
                out[k] = val
            elif v_str == "":
                idx += 1
                if idx < len(entries):
                    next_ind, next_txt, _ = entries[idx]
                    if next_ind > map_indent:
                        val, idx = _parse_block(idx, next_ind)
                    elif next_ind == map_indent and (next_txt == "-" or next_txt.startswith("- ")):
                        # Indentation-less sequence under mapping key (valid YAML)
                        val, idx = _parse_seq(idx, next_ind)
                    else:
                        val = None
                else:
                    val = None
                out[k] = val
            else:
                out[k] = _parse_yaml_scalar(v_str)
                idx += 1
        return out, idx

    parsed, _ = _parse_block(0, entries[0][0])
    return parsed


def load_strict_json_or_yaml(text: str) -> Dict[str, Any]:
    """Load JSON or YAML rejecting duplicate keys (pure-Python stdlib fallback if PyYAML absent)."""
    if len(text.encode("utf-8")) > MAX_POLICY_FILE_BYTES:
        raise PolicyError(f"policy file is too large (> {MAX_POLICY_FILE_BYTES} bytes)")

    def _no_dup_pairs(pairs: List[Tuple[str, Any]]) -> Dict[str, Any]:
        obj: Dict[str, Any] = {}
        for k, v in pairs:
            if k in obj:
                raise PolicyError(f"Duplicate key in policy file: {k!r}")
            obj[k] = v
        return obj

    stripped = text.lstrip()
    if stripped.startswith("{"):
        data = json.loads(text, object_pairs_hook=_no_dup_pairs)
        if not isinstance(data, dict):
            raise PolicyError("Policy root must be a mapping")
        return data

    try:
        import yaml  # type: ignore

        class UniqueKeyLoader(yaml.SafeLoader):
            pass

        def _construct_mapping(loader: Any, node: Any, deep: bool = False) -> Dict[str, Any]:
            mapping: Dict[str, Any] = {}
            for key_node, value_node in node.value:
                key = loader.construct_object(key_node, deep=deep)
                if key in mapping:
                    raise PolicyError(f"Duplicate key in YAML: {key!r}")
                mapping[key] = loader.construct_object(value_node, deep=deep)
            return mapping

        UniqueKeyLoader.add_constructor(
            yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping
        )
        data = yaml.load(text, Loader=UniqueKeyLoader)
        if not isinstance(data, dict):
            raise PolicyError("Policy root must be a mapping")
        return data
    except ImportError:
        data = _parse_strict_yaml_stdlib(text)
        if not isinstance(data, dict):
            raise PolicyError("Policy root must be a mapping")
        return data


def _check_keys(obj: Dict[str, Any], allowed: Set[str], ctx: str) -> None:
    unknown = set(obj.keys()) - allowed
    if unknown:
        raise PolicyError(f"Unknown key(s) in {ctx}: {sorted(unknown)}")


def _normalize_people_list(raw: Any, allow_nobody: bool = False, allow_approved_by: bool = False) -> List[str]:
    if isinstance(raw, str):
        items = [raw]
    elif isinstance(raw, list):
        if len(raw) == 0:
            raise PolicyError("People list cannot be empty []")
        if len(raw) > MAX_LIST_ENTRIES:
            raise PolicyError("People list exceeds 1024 entries")
        items = list(raw)
    else:
        raise PolicyError(f"Invalid people spec: {raw!r}")

    if items == ["nobody"]:
        if not allow_nobody:
            raise PolicyError("'nobody' is only allowed under findings.resolution")
        return ["nobody"]

    teams = 0
    pos_count = 0
    for it in items:
        if not isinstance(it, str):
            raise PolicyError(f"Invalid people item: {it!r}")
        if it == "nobody":
            raise PolicyError("'nobody' cannot be combined with other accounts")
        if it.startswith("!"):
            if len(it) < 2 or it[1].isspace():
                raise PolicyError(f"Invalid negation item (blank after '!'): {it!r}")
            body = it[1:]
        else:
            pos_count += 1
            body = it
        if body == "pr/approved_by" and not allow_approved_by:
            raise PolicyError("pr/approved_by is forbidden in seats")
        if "/" in body and not body.startswith(("pr/", "bot:")) and not body.startswith(("github:bot:",)):
            # Team like acme/sec or github:acme/sec
            teams += 1
    if pos_count == 0:
        raise PolicyError(f"People list must contain at least one positive item: {items!r}")
    if teams > MAX_TEAMS_PER_LIST:
        raise PolicyError(f"Team count {teams} exceeds limit {MAX_TEAMS_PER_LIST}")
    return items


class PolicyLoader:
    """Loads & strictly validates a chain of PolicyFile objects (org -> root -> subdirs)."""

    def __init__(self, parent_locals_chain: Optional[List[Dict[str, Any]]] = None) -> None:
        # ordered from nearest parent upward to root/org
        self.parent_locals_chain: List[Dict[str, Any]] = list(parent_locals_chain or [])

    def _validate_policy_path(self, policy_path: str) -> str:
        norm = policy_path.strip("/")
        parts = norm.split("/")
        # Support root or subdir `.agy-ship.yml` / `.agy-ship.yaml`
        if parts[-1] in (".agy-ship.yml", ".agy-ship.yaml"):
            if ".claude" in parts[:-1] or ".agy-ship" in parts[:-1]:
                raise PolicyError(f"Policy file cannot live inside a config folder: {policy_path!r}")
            return "/".join(parts[:-1])
        # Support `.claude/approvals.yml` / `.agy-ship/approvals.yml`
        if len(parts) < 2 or parts[-2] not in (".claude", ".agy-ship") or parts[-1] not in ("approvals.yml", "approvals.yaml"):
            raise PolicyError(f"Invalid policy path: {policy_path!r}")
        if ".claude" in parts[:-2] or ".agy-ship" in parts[:-2]:
            raise PolicyError(f"Policy file cannot live inside another config folder: {policy_path!r}")
        return "/".join(parts[:-2])

    def _lookup_local(
        self,
        name: str,
        own_locals: Dict[str, Any],
        from_parent: bool,
        stack: Tuple[str, ...],
    ) -> Any:
        if name in stack:
            raise PolicyError(f"Circular local reference: {' -> '.join(stack + (name,))}")
        if len(stack) >= MAX_LOCAL_CHAIN_DEPTH:
            raise PolicyError(f"Local chain depth exceeds {MAX_LOCAL_CHAIN_DEPTH}: {name}")

        chain = self.parent_locals_chain if from_parent else [own_locals] + self.parent_locals_chain
        for idx, scope in enumerate(chain):
            if name in scope:
                val = scope[name]
                # Lexical scoping for sub-references: resolve relative to the scope that defined it
                defining_own = scope
                defining_parents = chain[idx + 1:]
                sub_loader = PolicyLoader(defining_parents)
                return sub_loader._expand_value(val, defining_own, stack + (name,))
        raise PolicyError(f"Unknown local reference: {'@^' if from_parent else '@'}{name}")

    def _expand_string_condition_locals(
        self, cond: str, own_locals: Dict[str, Any], stack: Tuple[str, ...]
    ) -> str:
        # Replace unescaped @name or @^name inside condition strings
        def _repl(m: re.Match[str]) -> str:
            prefix = m.group(1)
            caret = m.group(2)
            name = m.group(3)
            val = self._lookup_local(name, own_locals, bool(caret), stack)
            if isinstance(val, bool):
                return prefix + ("true" if val else "false")
            if isinstance(val, int):
                return prefix + str(val)
            if isinstance(val, list):
                rendered = []
                for x in val:
                    rendered.append(str(x))
                return prefix + "[" + ", ".join(rendered) + "]"
            if isinstance(val, str):
                return prefix + val
            raise PolicyError(f"Local @{name} cannot be interpolated into condition")

        # Keep \@ literal
        out = re.sub(r"(^|[^\\])@(\^?)([A-Za-z_][A-Za-z0-9_]*)", _repl, cond)
        return out.replace(r"\@", "@")

    def _expand_value(self, val: Any, own_locals: Dict[str, Any], stack: Tuple[str, ...]) -> Any:
        if isinstance(val, str):
            if val.startswith(r"\@"):
                return val[1:]
            if val.startswith("@^"):
                return self._lookup_local(val[2:], own_locals, True, stack)
            if val.startswith("@"):
                return self._lookup_local(val[1:], own_locals, False, stack)
            return val
        if isinstance(val, list):
            if len(val) > MAX_LIST_ENTRIES:
                raise PolicyError(f"List exceeds {MAX_LIST_ENTRIES} entries")
            out: List[Any] = []
            for item in val:
                if isinstance(item, str) and item.startswith("!@"):
                    caret = item.startswith("!@^")
                    lname = item[3:] if caret else item[2:]
                    resolved = self._lookup_local(lname, own_locals, caret, stack)
                    seq = resolved if isinstance(resolved, list) else [resolved]
                    for x in seq:
                        if not isinstance(x, str):
                            raise PolicyError(f"!@{lname} must expand to strings")
                        out.append(x if x.startswith("!") else "!" + x)
                elif isinstance(item, str) and item.startswith("@"):
                    caret = item.startswith("@^")
                    lname = item[2:] if caret else item[1:]
                    resolved = self._lookup_local(lname, own_locals, caret, stack)
                    if isinstance(resolved, list):
                        out.extend(resolved)
                    else:
                        out.append(resolved)
                else:
                    out.append(self._expand_value(item, own_locals, stack))
            return out
        if isinstance(val, dict):
            # Support `use` inside a map local (explain.md:201, tune.md:127)
            if "use" in val:
                return self._apply_use(val, own_locals, RULE_USE_COPY_KEYS, stack, allow_unset=False)
            return {k: self._expand_value(v, own_locals, stack) for k, v in val.items()}
        return val

    def _apply_use(
        self,
        item: Dict[str, Any],
        own_locals: Dict[str, Any],
        allowed_copy: Set[str],
        stack: Tuple[str, ...],
        allow_unset: bool = True,
    ) -> Dict[str, Any]:
        merged: Dict[str, Any] = {}
        use_list = item.get("use")
        if use_list is not None:
            if not isinstance(use_list, list) or len(use_list) > MAX_USE_NAMES:
                raise PolicyError(f"use must be a list of at most {MAX_USE_NAMES} local names")
            for ref in use_list:
                if not isinstance(ref, str) or not ref.startswith("@"):
                    raise PolicyError(f"use entry must be '@name', got {ref!r}")
                caret = ref.startswith("@^")
                lname = ref[2:] if caret else ref[1:]
                m = self._lookup_local(lname, own_locals, caret, stack)
                if not isinstance(m, dict):
                    raise PolicyError(f"use local {ref!r} must hold a map")
                for k, v in m.items():
                    if k not in allowed_copy:
                        raise PolicyError(f"Map local {ref!r} contains disallowed key {k!r} for use")
                    if k == "verdict" and isinstance(merged.get("verdict"), dict) and isinstance(v, dict):
                        merged["verdict"] = {**merged["verdict"], **copy.deepcopy(v)}
                    else:
                        merged[k] = copy.deepcopy(v)
        for k, v in item.items():
            if k == "use":
                continue
            if not allow_unset and v == "unset":
                raise PolicyError(f"'unset' is not allowed inside a map local with use: {k!r}")
            expanded = v if k == "purpose" else self._expand_value(v, own_locals, stack)
            if k == "verdict" and isinstance(merged.get("verdict"), dict) and isinstance(expanded, dict):
                merged["verdict"] = {**merged["verdict"], **expanded}
            else:
                merged[k] = expanded
        return merged

    def _parse_verdict(self, raw: Dict[str, Any], is_override: bool = False, parent_claude: Optional[str] = None) -> Verdict:
        _check_keys(raw, VERDICT_KEYS, "verdict")
        if "claude" in raw and "agy" in raw:
            raise PolicyError("verdict cannot specify both 'claude' and 'agy'")
        claude = raw.get("claude") if "claude" in raw else raw.get("agy")
        if not is_override and claude is None:
            raise PolicyError("verdict requires 'claude'")
        if claude is not None and claude not in ("approves", "comments", "blocks"):
            raise PolicyError(f"Invalid verdict.claude: {claude!r}")
        effective_claude = claude or parent_claude
        seats_raw = raw.get("seats")
        if effective_claude == "blocks" and seats_raw is not None:
            raise PolicyError("verdict.seats is refused beside claude: blocks")
        if not is_override and effective_claude != "blocks" and seats_raw is None:
            raise PolicyError("verdict requires 'seats' unless claude: blocks")
        if is_override and parent_claude == "blocks" and claude in ("approves", "comments") and seats_raw is None:
            raise PolicyError("Override lifting 'blocks' must specify 'seats'")

        seats: Optional[List[SeatSet]] = None
        if seats_raw is not None:
            if isinstance(seats_raw, bool):
                raise PolicyError("verdict.seats cannot be boolean")
            if isinstance(seats_raw, int):
                if seats_raw < 0 or seats_raw > 16:
                    raise PolicyError(f"verdict.seats integer {seats_raw} out of [0, 16]")
                seats = [] if seats_raw == 0 else [SeatSet(count=seats_raw, from_spec=["humans"])]
            elif isinstance(seats_raw, list):
                if len(seats_raw) > MAX_SEAT_SETS:
                    raise PolicyError(f"verdict.seats exceeds {MAX_SEAT_SETS} sets")
                seats = []
                for s in seats_raw:
                    if not isinstance(s, dict):
                        raise PolicyError(f"Seat set must be map, got {s!r}")
                    _check_keys(s, SEAT_SET_KEYS, "seat set")
                    cnt = s.get("count")
                    if isinstance(cnt, bool) or not isinstance(cnt, int) or cnt < 1 or cnt > 16:
                        raise PolicyError(f"seat set count must be int in [1, 16], got {cnt!r}")
                    if "from" not in s:
                        raise PolicyError("seat set requires 'from'")
                    from_list = _normalize_people_list(s["from"], allow_nobody=False, allow_approved_by=False)
                    seats.append(SeatSet(count=cnt, from_spec=from_list))
            else:
                raise PolicyError(f"Invalid seats: {seats_raw!r}")

        max_age_secs: Optional[int] = None
        if "max_age" in raw:
            if raw["max_age"] == "unset":
                max_age_secs = None
            else:
                max_age_secs = parse_duration_secs(raw["max_age"])
        return Verdict(claude=effective_claude or "comments", seats=seats, max_age_secs=max_age_secs)

    def _parse_resolution_spec(self, raw: Any, own_locals: Dict[str, Any]) -> Any:
        if raw == "unset":
            return "unset"
        if raw == "nobody":
            return "nobody"
        if isinstance(raw, str):
            return _normalize_people_list(raw, allow_nobody=True, allow_approved_by=True)
        if isinstance(raw, list):
            if len(raw) == 0:
                raise PolicyError("resolution list cannot be empty []")
            if all(isinstance(x, dict) for x in raw):
                if len(raw) > MAX_RESOLUTION_SETS:
                    raise PolicyError(f"resolution sets exceed {MAX_RESOLUTION_SETS}")
                sets: List[ResolutionSet] = []
                seen_catchall = False
                for idx, entry in enumerate(raw):
                    _check_keys(entry, RESOLUTION_SET_KEYS, "resolution set")
                    if "from" not in entry:
                        raise PolicyError("resolution set requires 'from'")
                    if_raw = entry.get("if")
                    if if_raw is None:
                        if seen_catchall or idx != len(raw) - 1:
                            raise PolicyError("Catch-all resolution set without 'if' must appear only once and last")
                        seen_catchall = True
                        cond = None
                    else:
                        cond = self._normalize_condition(if_raw, own_locals, in_reuse=False, in_resolution=True)
                    from_spec = _normalize_people_list(entry["from"], allow_nobody=True, allow_approved_by=True)
                    sets.append(ResolutionSet(from_spec=from_spec, if_expr=cond))
                return sets
            if any(isinstance(x, dict) for x in raw):
                raise PolicyError("resolution list cannot mix sets and account names")
            return _normalize_people_list(raw, allow_nobody=False, allow_approved_by=True)
        if isinstance(raw, dict):
            if len(raw) == 0:
                raise PolicyError("resolution map cannot be empty {}")
            out: Dict[str, Any] = {}
            for k, v in raw.items():
                if not isinstance(k, str) or "(" in k or _canonical_builtin_name(k) == "claude/diff":
                    raise PolicyError(f"Invalid classifier key in findings.resolution: {k!r}")
                if v == "unset":
                    raise PolicyError(f"'unset' is not allowed under findings.resolution.{k}")
                out[k] = self._parse_resolution_spec(v, own_locals)
            return out
        raise PolicyError(f"Invalid findings.resolution: {raw!r}")

    def _normalize_condition(
        self, raw: Any, own_locals: Dict[str, Any], in_reuse: bool, in_resolution: bool = False
    ) -> Union[bool, str]:
        if isinstance(raw, bool):
            return raw
        if not isinstance(raw, str):
            raise PolicyError(f"Condition must be bool or string, got {raw!r}")
        expanded = self._expand_string_condition_locals(raw, own_locals, ()).strip()
        if expanded == "true":
            return True
        if expanded == "false":
            return False
        if len(expanded) > MAX_CONDITION_CHARS:
            raise PolicyError(f"Condition exceeds {MAX_CONDITION_CHARS} characters")
        # Syntax-validate immediately!
        ConditionParser(expanded, in_reuse=in_reuse, in_resolution=in_resolution).parse()
        return expanded

    def _parse_reuse(
        self,
        raw: Any,
        own_locals: Dict[str, Any],
        classifiers_in_rule: Set[str],
        file_reuse_condition_classifiers: Set[str],
        file_reuse_keys: Set[str],
    ) -> Optional[Dict[str, Union[bool, str]]]:
        if raw is None or raw == "unset":
            return None
        if isinstance(raw, (bool, str)):
            cond = self._normalize_condition(raw, own_locals, in_reuse=True)
            if isinstance(cond, str):
                file_reuse_condition_classifiers.update(_extract_classifiers_from_cond(cond))
            out: Dict[str, Union[bool, str]] = {"seats": cond}
            for cname in classifiers_in_rule:
                out[cname] = cond
                file_reuse_keys.add(cname)
            return out
        if isinstance(raw, dict):
            out = {}
            for k, v in raw.items():
                if k in ("claude", "agy", "claude/diff", "agy/diff"):
                    raise PolicyError(f"Refused key under reuse: {k!r}")
                if v == "unset":
                    continue
                if isinstance(v, str) and v in DIFF_ORDER:
                    raise PolicyError(f"reuse takes a condition, never bare word {v!r}")
                cond = self._normalize_condition(v, own_locals, in_reuse=True)
                if isinstance(cond, str):
                    file_reuse_condition_classifiers.update(_extract_classifiers_from_cond(cond))
                if k != "seats":
                    file_reuse_keys.add(k)
                out[k] = cond
            return out
        raise PolicyError(f"Invalid reuse spec: {raw!r}")

    def load(self, raw: Union[str, Dict[str, Any]], policy_path: str = ".claude/approvals.yml", is_org_policy: bool = False) -> PolicyFile:
        directory = self._validate_policy_path(policy_path)
        data = load_strict_json_or_yaml(raw) if isinstance(raw, str) else raw
        if not isinstance(data, dict):
            raise PolicyError("Policy root must be a mapping")
        _check_keys(data, FILE_KEYS, "policy file")

        # version must be bare integer 1 (not True, not "1")
        ver = data.get("version")
        if type(ver) is not int or ver != 1:
            raise PolicyError(f"policy file must be version 1 (bare int), got {ver!r}")

        file_mode = data.get("mode", "enforce")
        file_nested = data.get("nested", "overwrite")
        file_run = data.get("run", "sequential")
        if file_mode not in ("enforce", "observe"):
            raise PolicyError(f"Invalid mode: {file_mode!r}")
        if file_nested not in ("overwrite", "inherit", "bypass"):
            raise PolicyError(f"Invalid nested: {file_nested!r}")
        if file_run not in ("sequential", "parallel"):
            raise PolicyError(f"Invalid run: {file_run!r}")

        own_locals = data.get("locals", {})
        if not isinstance(own_locals, dict):
            raise PolicyError("locals must be a mapping")
        if len(own_locals) > MAX_LOCALS_PER_FILE:
            raise PolicyError(f"locals count {len(own_locals)} exceeds {MAX_LOCALS_PER_FILE}")

        raw_rules = data.get("rules")
        if not isinstance(raw_rules, list):
            raise PolicyError("policy file requires 'rules' list")
        if len(raw_rules) > MAX_RULES_PER_FILE:
            raise PolicyError(f"rules count {len(raw_rules)} exceeds {MAX_RULES_PER_FILE}")

        total_overrides = 0
        repo_classifiers: Set[str] = set()
        repo_runs: Set[str] = set()
        file_reuse_cond_classifiers: Set[str] = set()
        file_reuse_keys: Set[str] = set()
        rules: List[Rule] = []

        for idx, r_in in enumerate(raw_rules):
            if not isinstance(r_in, dict):
                raise PolicyError(f"Rule #{idx} must be a mapping")
            _check_keys(r_in, RULE_KEYS, f"rule #{idx}")
            r = self._apply_use(r_in, own_locals, RULE_USE_COPY_KEYS, ())

            purpose = r.get("purpose")
            if not isinstance(purpose, str) or not purpose or "\n" in purpose or len(purpose) > MAX_PURPOSE_CHARS:
                raise PolicyError(f"Rule #{idx} requires single-line purpose <= {MAX_PURPOSE_CHARS} chars")

            paths = r.get("paths")
            if not isinstance(paths, list) or len(paths) == 0:
                raise PolicyError(f"Rule #{idx} requires non-empty 'paths' list")
            pos_paths = [p for p in paths if isinstance(p, str) and not p.startswith("!")]
            if len(pos_paths) == 0:
                raise PolicyError(f"Rule #{idx} paths must have at least one positive pattern")
            if len(pos_paths) > MAX_PATHS_PER_RULE:
                raise PolicyError(f"Rule #{idx} positive paths {len(pos_paths)} > {MAX_PATHS_PER_RULE}")
            for p in paths:
                if not isinstance(p, str):
                    raise PolicyError(f"Rule #{idx} path must be string: {p!r}")
                core_p = p[1:] if p.startswith("!") else p
                if core_p.startswith("/") or core_p.endswith("/") or core_p.startswith("./") or ".." in core_p.split("/"):
                    raise PolicyError(f"Invalid path pattern: {p!r}")
                if core_p.startswith("org:") and core_p != "org:**" and "/" not in core_p[4:]:
                    raise PolicyError(f"org: pattern must include a path segment: {p!r}")

            r_mode = "observe" if file_mode == "observe" else r.get("mode", file_mode)
            r_nested = r.get("nested", file_nested)
            r_run = r.get("run", file_run)
            if r_mode not in ("enforce", "observe") or r_nested not in ("overwrite", "inherit", "bypass") or r_run not in ("sequential", "parallel"):
                raise PolicyError(f"Rule #{idx} has invalid mode/nested/run")

            r_if = self._normalize_condition(r.get("if", True), own_locals, in_reuse=False)
            verdict = self._parse_verdict(r["verdict"], is_override=False) if "verdict" in r else None

            advisory = r.get("advisory", [])
            if not isinstance(advisory, list):
                raise PolicyError(f"Rule #{idx} advisory must be a list")

            classifiers_in_rule: Set[str] = set()
            if isinstance(r_if, str):
                for c in _extract_classifiers_from_cond(r_if):
                    classifiers_in_rule.add(c)
            for a in advisory:
                base_c = _strip_classifier_call(a)
                classifiers_in_rule.add(base_c)
                if base_c.startswith("repo/"):
                    repo_classifiers.add(base_c.split("@")[0])
                    repo_runs.add(a)

            overrides_raw = r.get("override", [])
            if not isinstance(overrides_raw, list):
                raise PolicyError(f"Rule #{idx} override must be a list")
            if len(overrides_raw) > MAX_OVERRIDES_PER_RULE:
                raise PolicyError(f"Rule #{idx} overrides {len(overrides_raw)} > {MAX_OVERRIDES_PER_RULE}")
            total_overrides += len(overrides_raw)
            if total_overrides > MAX_OVERRIDES_PER_FILE:
                raise PolicyError(f"File total overrides {total_overrides} > {MAX_OVERRIDES_PER_FILE}")

            overrides: List[Override] = []
            for oidx, o_in in enumerate(overrides_raw):
                if not isinstance(o_in, dict):
                    raise PolicyError(f"Rule #{idx} override #{oidx} must be a mapping")
                _check_keys(o_in, OVERRIDE_KEYS, f"rule #{idx} override #{oidx}")
                o = self._apply_use(o_in, own_locals, OVERRIDE_USE_COPY_KEYS, ())
                if "if" not in o:
                    raise PolicyError(f"Rule #{idx} override #{oidx} requires 'if'")
                if not any(k in o for k in ("verdict", "reuse", "findings")):
                    raise PolicyError(f"Rule #{idx} override #{oidx} requires verdict, reuse, or findings")
                o_if = self._normalize_condition(o["if"], own_locals, in_reuse=False)
                if isinstance(o_if, str):
                    for c in _extract_classifiers_from_cond(o_if):
                        classifiers_in_rule.add(c)
                v_patch = None
                if "verdict" in o:
                    # Validate patch against rule's claude
                    self._parse_verdict(
                        o["verdict"],
                        is_override=True,
                        parent_claude=verdict.claude if verdict else None,
                    )
                    v_patch = o["verdict"]
                o_reuse = None
                if "reuse" in o:
                    o_reuse = "unset" if o["reuse"] == "unset" else self._parse_reuse(
                        o["reuse"], own_locals, classifiers_in_rule, file_reuse_cond_classifiers, file_reuse_keys
                    )
                o_findings = None
                if "findings" in o:
                    if not isinstance(o["findings"], dict) or "resolution" not in o["findings"]:
                        raise PolicyError("findings requires 'resolution'")
                    o_findings = self._parse_resolution_spec(o["findings"]["resolution"], own_locals)
                overrides.append(Override(
                    if_expr=o_if, verdict_patch=v_patch, reuse=o_reuse, findings=o_findings, purpose=o.get("purpose")
                ))

            for c in classifiers_in_rule:
                if c.startswith("repo/"):
                    repo_classifiers.add(c.split("@")[0])
                    repo_runs.add(c)

            r_reuse = self._parse_reuse(
                r.get("reuse"), own_locals, classifiers_in_rule, file_reuse_cond_classifiers, file_reuse_keys
            )

            r_findings = None
            if "findings" in r:
                if not isinstance(r["findings"], dict) or "resolution" not in r["findings"]:
                    raise PolicyError("findings requires 'resolution'")
                r_findings = self._parse_resolution_spec(r["findings"]["resolution"], own_locals)

            # Rules without verdict validation (explain.md:143)
            if verdict is None:
                if overrides:
                    raise PolicyError(f"Rule #{idx} without verdict cannot have overrides")
                if r_reuse and "seats" in r_reuse:
                    raise PolicyError(f"Rule #{idx} without verdict cannot have reuse.seats")
                has_non_seat_reuse = bool(r_reuse and any(k != "seats" for k in r_reuse))
                if not (r_findings is not None or len(advisory) > 0 or has_non_seat_reuse):
                    raise PolicyError(f"Rule #{idx} without verdict must carry findings, non-empty advisory, or classifier reuse")

            rules.append(Rule(
                purpose=purpose,
                paths=paths,
                policy_dir=directory,
                is_org_policy=is_org_policy,
                mode=r_mode,
                nested=r_nested,
                run=r_run,
                if_expr=r_if,
                verdict=verdict,
                overrides=overrides,
                advisory=advisory,
                reuse=r_reuse,
                findings_resolution=r_findings,
                rule_id=f"{policy_path}#rule-{idx}",
            ))

        if len(repo_classifiers) > MAX_REPO_CLASSIFIERS_PER_FILE:
            raise PolicyError(f"Repository classifiers {len(repo_classifiers)} > {MAX_REPO_CLASSIFIERS_PER_FILE}")
        if len(repo_runs) > MAX_REPO_RUNS_PER_FILE:
            raise PolicyError(f"Repository classifier runs {len(repo_runs)} > {MAX_REPO_RUNS_PER_FILE}")
        # Self-referencing reuse check (tune.md:223)
        overlap = file_reuse_cond_classifiers & file_reuse_keys
        if overlap:
            raise PolicyError(f"Classifier read by a reuse condition cannot have its own reuse line: {sorted(overlap)}")

        # File whose rules with a verdict all say observe observes (explain.md:141)
        verdict_rules = [r for r in rules if r.verdict is not None]
        effective_mode = "observe" if (file_mode == "observe" or (verdict_rules and all(r.mode == "observe" for r in verdict_rules))) else "enforce"

        return PolicyFile(
            path=policy_path,
            directory=directory,
            is_org_policy=is_org_policy,
            mode=effective_mode,
            nested=file_nested,
            run=file_run,
            locals_map=own_locals,
            rules=rules,
        )


# ============================================================================
# 4. CONDITION PARSER & TRI-STATE EVALUATOR (explain.md:183-191)
# ============================================================================

def _strip_classifier_call(text: str) -> str:
    return re.sub(r"\([^)]*\)", "", text).split(".")[0].strip()


def _extract_classifiers_from_cond(cond: str) -> Set[str]:
    out: Set[str] = set()
    for m in re.finditer(r"\b((?:claude|agy)/code_review|repo/[a-z0-9_]+(?:@[0-9]+)?|org/[a-z0-9_]+(?:@[0-9]+)?)\b", cond):
        out.add(_canonical_builtin_name(m.group(1)))
    return out


_TOKEN_RE = re.compile(
    r"\s*(?:"
    r"(?P<LPAREN>\()|"
    r"(?P<RPAREN>\))|"
    r"(?P<LBRACK>\[)|"
    r"(?P<RBRACK>\])|"
    r"(?P<COMMA>,)|"
    r"(?P<OP><=|>=|!=|=|<|>)|"
    r"(?P<SQUOTE>'(?:[^'\\]|\\.)*')|"
    r"(?P<CALL>(?:(?:claude|agy)/code_review|repo/[a-z0-9_]+(?:@[0-9]+)?|org/[a-z0-9_]+(?:@[0-9]+)?)\([^)]*\)(?:\.[a-z0-9_]+)?)|"
    r"(?P<IDENT>[A-Za-z0-9_./:@!-]+)"
    r")"
)


@dataclass
class _Node:
    kind: str
    args: Tuple[Any, ...]


class ConditionParser:
    """Strict recursive-descent parser enforcing Approvals v1 condition grammar."""

    def __init__(self, text: str, in_reuse: bool = False, in_resolution: bool = False) -> None:
        self.text = text
        self.in_reuse = in_reuse
        self.in_resolution = in_resolution
        self.tokens: List[Tuple[str, str]] = []
        pos = 0
        while pos < len(text):
            if text[pos].isspace():
                pos += 1
                continue
            m = _TOKEN_RE.match(text, pos)
            if not m or m.end() == pos:
                raise PolicyError(f"Unexpected token in condition at {pos}: {text[pos:]!r}")
            kind = m.lastgroup or "IDENT"
            self.tokens.append((kind, m.group(kind)))
            pos = m.end()
        self.idx = 0

    def _peek(self) -> Optional[Tuple[str, str]]:
        return self.tokens[self.idx] if self.idx < len(self.tokens) else None

    def _next(self) -> Tuple[str, str]:
        tok = self.tokens[self.idx]
        self.idx += 1
        return tok

    def parse(self) -> _Node:
        node = self._parse_expr(depth=0)
        if self._peek() is not None:
            raise PolicyError(f"Trailing token in condition: {self._peek()!r}")
        return node

    def _parse_expr(self, depth: int) -> _Node:
        if depth > MAX_PAREN_DEPTH:
            raise PolicyError(f"Condition parenthesis nesting exceeds {MAX_PAREN_DEPTH}")
        terms = [self._parse_term(depth)]
        logical_op: Optional[str] = None
        while True:
            pk = self._peek()
            if pk and pk[0] == "IDENT" and pk[1] in ("AND", "OR"):
                op = self._next()[1]
                if logical_op is None:
                    logical_op = op
                elif logical_op != op:
                    raise PolicyError("Cannot mix AND and OR at the same level; use parentheses")
                terms.append(self._parse_term(depth))
            else:
                break
        if logical_op is None:
            return terms[0]
        return _Node(logical_op, tuple(terms))

    def _parse_term(self, depth: int) -> _Node:
        pk = self._peek()
        if pk is None:
            raise PolicyError("Unexpected end of condition")
        if pk[0] == "IDENT" and pk[1] == "NOT":
            raise PolicyError("NOT operator is not supported in conditions")
        if pk[0] == "LPAREN":
            self._next()
            inner = self._parse_expr(depth + 1)
            if self._peek() != ("RPAREN", ")"):
                raise PolicyError("Unclosed '(' in condition")
            self._next()
            return inner
        return self._parse_atom()

    def _parse_rhs_value(self) -> Any:
        pk = self._peek()
        if pk is None:
            raise PolicyError("Expected value on right-hand side of comparison")
        if pk[0] == "LBRACK":
            self._next()
            vals: List[Any] = []
            while True:
                vals.append(self._parse_rhs_scalar())
                if self._peek() == ("COMMA", ","):
                    self._next()
                    continue
                if self._peek() == ("RBRACK", "]"):
                    self._next()
                    break
                raise PolicyError(f"Expected ',' or ']' in list, got {self._peek()!r}")
            return vals
        return self._parse_rhs_scalar()

    def _parse_rhs_scalar(self) -> Any:
        kind, val = self._next()
        if kind == "SQUOTE":
            return ("quoted", val[1:-1])
        if kind == "IDENT":
            if val.isdigit():
                return ("int", int(val))
            return ("bare", val)
        raise PolicyError(f"Unexpected RHS token: {(kind, val)!r}")

    def _parse_atom(self) -> _Node:
        quantifier: Optional[str] = None
        pk = self._peek()
        if pk and pk[0] == "IDENT" and pk[1] in ("ANY", "ALL"):
            quantifier = self._next()[1]
        lhs_kind, lhs = self._next()
        if lhs_kind not in ("IDENT", "CALL"):
            raise PolicyError(f"Invalid LHS in condition: {(lhs_kind, lhs)!r}")
        if lhs == "finding/severity" and not self.in_resolution:
            raise PolicyError("finding/severity is only allowed in a resolution set's if")
        if _canonical_builtin_name(lhs) == "claude/diff" and not self.in_reuse:
            raise PolicyError(f"{lhs} is only allowed under reuse")

        op_tok = self._peek()
        if not op_tok or op_tok[0] != "OP":
            raise PolicyError(f"Expected operator after {lhs!r}, got {op_tok!r}")
        op = self._next()[1]
        rhs = self._parse_rhs_value()

        # Grammar validations
        if lhs in ("pr/authors", "pr/approved_by"):
            is_empty_check = lhs == "pr/approved_by" and rhs == ("bare", "empty")
            if is_empty_check:
                if quantifier is not None:
                    raise PolicyError("pr/approved_by = empty takes no ANY or ALL")
            elif quantifier is None:
                raise PolicyError(f"Bare {lhs} without ANY or ALL is refused")
            if op not in ("=", "!="):
                raise PolicyError(f"{lhs} only supports = and !=")
        elif quantifier is not None:
            raise PolicyError(f"{quantifier} is only allowed before pr/authors or pr/approved_by")

        if lhs == "finding/severity":
            if not isinstance(rhs, tuple) or rhs[0] != "bare" or rhs[1] not in SEVERITY_ORDER or rhs[1] == "none":
                raise PolicyError(f"Invalid finding/severity value: {rhs!r}")
            if (op == "<" and rhs[1] == "minimal") or (op == ">" and rhs[1] == "critical"):
                raise PolicyError(f"Impossible finding/severity comparison: {op} {rhs[1]}")

        if isinstance(rhs, tuple) and rhs[0] == "bare" and rhs[1] in ("error", "incomplete"):
            if op != "=":
                raise PolicyError(f"{rhs[1]} only supports '=' operator")
            if self.in_reuse:
                raise PolicyError(f"= {rhs[1]} is forbidden in reuse conditions")

        return _Node("ATOM", (quantifier, lhs, op, rhs))


# ============================================================================
# 5. PR RUNTIME MODEL, RESOLVES, REUSE & 8-STEP EVALUATION ENGINE
# ============================================================================

@dataclass
class ChangedFile:
    path: str
    previous_path: Optional[str] = None
    status: str = "modified"                 # added | modified | removed | renamed
    diff_lines: int = 0
    is_binary: bool = False
    mode_changed: bool = False
    is_symlink: bool = False
    is_submodule: bool = False


@dataclass
class ReviewRecord:
    reviewer: str
    state: str                               # APPROVED | CHANGES_REQUESTED | COMMENTED
    commit_sha: str
    submitted_at: float
    is_bot: bool = False
    is_claude_app: bool = False
    approved_diff_files: Set[str] = field(default_factory=set)
    dismissed_by_github_on_push: bool = False
    dismissed_by_human: Optional[str] = None
    via_comment_approve: bool = False
    comment_had_full_sha: bool = True
    comment_edited_or_hidden: bool = False
    push_timestamp: float = 0.0


@dataclass
class FindingThread:
    finding_id: str
    classifier: str                          # e.g. "claude/code_review" or "repo/change_risk"
    severity: str                            # minimal | low | medium | high | critical
    file_path: Optional[str]                 # None = PR-level / no thread
    has_thread: bool = True
    is_resolved: bool = False
    resolved_by: Optional[str] = None
    resolved_by_bot: bool = False
    resolved_by_claude_app: bool = False
    resolved_by_classifier_run: bool = False
    classifier_read_full_diff: bool = True
    resolved_at: float = 0.0
    first_comment_edited_or_deleted: bool = False
    via_command_resolve: bool = False
    is_nit: bool = False


@dataclass
class ClassifierOutcome:
    status: str                              # complete | running | error | incomplete | dropped
    outputs: Dict[str, Any] = field(default_factory=dict)
    default_output: Optional[str] = None     # single output value or pass/fail
    completed_at: float = 0.0
    review_level: Optional[str] = None       # quick | standard | deep (for CR)
    pushes_since_run: int = 0
    changed_protected_since_run: bool = False
    file_left_pr_since_run: bool = False
    added_reviewers: List[str] = field(default_factory=list)


@dataclass
class PullRequestContext:
    repo_name: str
    base_branch: str
    head_sha: str
    opener: str
    opener_is_bot: bool = False
    opener_is_claude_app: bool = False
    is_fork: bool = False
    is_draft: bool = False
    repo_visibility: str = "private"         # public | internal | private
    host: str = "github.com"
    now: float = 1_000_000.0
    first_evaluated_at: float = 999_000.0
    latest_commit_author: str = ""
    latest_commit_pusher: str = ""
    latest_commit_pushed_at: float = 999_500.0
    latest_commit_is_first_commit: bool = True
    latest_commit_claude_hosted_verified: bool = False
    all_authors: Set[str] = field(default_factory=set)
    authors_indeterminate: bool = False
    third_party_pushed: bool = False
    past_author_seat_holders: Set[str] = field(default_factory=set)
    write_access_users: Set[str] = field(default_factory=set)
    write_access_bots: Set[str] = field(default_factory=set)
    teams: Dict[str, Set[str]] = field(default_factory=dict)
    changed_files: List[ChangedFile] = field(default_factory=list)
    files_changed_since_last_push: Set[str] = field(default_factory=set)
    push_has_new_ci_or_build_file: bool = False
    push_has_unratable_diff: bool = False    # binary / mode / submodule / too large
    diff_rating_vs_last_eval: Optional[str] = None        # trivial | same_intent | different
    diff_rating_by_approval_sha: Dict[str, Optional[str]] = field(default_factory=dict)
    reviews: List[ReviewRecord] = field(default_factory=list)
    classifier_outcomes: Dict[str, ClassifierOutcome] = field(default_factory=dict)
    cross_pr_cr_failed_same_commit: bool = False
    threads: List[FindingThread] = field(default_factory=list)
    claude_approved_head: bool = False
    policy_tree_files_count: int = 1
    policy_tree_bytes: int = 1024


@dataclass
class EvaluationResult:
    conclusion: str                          # GREEN | RED | IN_PROGRESS | NEUTRAL | NO_CHECK
    title: str
    claude_action: str                       # approves | comments | blocks | none
    claude_will_approve: bool
    missing_seats: List[str] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)
    threads_to_reopen: List[str] = field(default_factory=list)


def _compare(op: str, lhs: Any, rhs: Any) -> bool:
    if op == "=":
        return lhs == rhs
    if op == "!=":
        return lhs != rhs
    if op == "<":
        return lhs < rhs
    if op == "<=":
        return lhs <= rhs
    if op == ">":
        return lhs > rhs
    if op == ">=":
        return lhs >= rhs
    raise PolicyError(f"Unknown operator {op}")


def _account_in_people_spec(
    account: str,
    is_bot: bool,
    is_claude_app: bool,
    spec: Sequence[str],
    pr: PullRequestContext,
    has_write: bool,
    approved_by_set: Set[str],
) -> bool:
    if spec == ["nobody"]:
        return False

    def _matches_atom(atom: str) -> bool:
        if atom == "humans":
            return (not is_bot) and has_write
        if atom == "bots":
            return is_bot and has_write
        if atom == "everyone":
            return has_write
        if atom == "pr/authors":
            return account in pr.all_authors
        if atom == "pr/opened_by":
            return account == pr.opener
        if atom == "pr/approved_by":
            return account in approved_by_set
        if atom.startswith("bot:"):
            bname = atom[4:]
            if bname == "claude":
                return is_claude_app
            return is_bot and account == bname
        if "/" in atom:
            return account in pr.teams.get(atom, set()) and has_write
        # Plain login
        return (not is_bot) and account == atom and has_write

    matched = False
    for item in spec:
        if item.startswith("!"):
            continue
        if _matches_atom(item):
            matched = True
            break
    if not matched:
        return False
    for item in spec:
        if item.startswith("!") and _matches_atom(item[1:]):
            return False
    return True


def _eval_resolution_list_for_rule(
    rule: Rule,
    classifier: str,
    finding_severity: str,
    pr: PullRequestContext,
    approved_by_set: Set[str],
) -> Optional[List[str]]:
    """Return effective allowed people list for a rule & classifier, or None if rule has no say."""
    res = rule.findings_resolution
    if res is None or res == "unset":
        return None
    if isinstance(res, dict):
        if classifier not in res:
            return None
        target = res[classifier]
    else:
        target = res
    if target == "nobody":
        return ["nobody"]
    if isinstance(target, list) and target and isinstance(target[0], ResolutionSet):
        for rset in target:
            if rset.if_expr is None:
                return rset.from_spec
            st = _eval_condition(
                rset.if_expr, pr, rule, set(), {}, approved_by_set,
                finding_severity=finding_severity, in_resolution=True
            )
            if st == TriState.TRUE:
                return rset.from_spec
        return None  # No set matched -> rule has no say (explain.md:155)
    return list(target)


def evaluate_thread_resolves(
    pr: PullRequestContext,
    file_rules_map: Dict[str, List[Rule]],
    approved_by_set: Set[str],
) -> Tuple[Dict[str, str], Optional[str], List[str], List[str]]:
    """
    Exact Thread Resolve decision engine (resolves.md + explain.md:149-167).
    Returns: (effective_severity_by_classifier, cr_effective_answer_override, threads_to_reopen, notes)
    """
    notes: List[str] = []
    threads_to_reopen: List[str] = []
    all_covered_files = sorted(file_rules_map.keys())

    # Identify changed files covered by any active rule that compares claude/code_review answer (= pass/= fail/!=)
    cr_answer_files: List[str] = []
    for fpath, rlist in file_rules_map.items():
        for r in rlist:
            conds: List[str] = []
            if isinstance(r.if_expr, str):
                conds.append(r.if_expr)
            for ov in r.overrides:
                if isinstance(ov.if_expr, str):
                    conds.append(ov.if_expr)
            if r.reuse:
                for rv in r.reuse.values():
                    if isinstance(rv, str):
                        conds.append(rv)
            if any(re.search(r"(?:claude|agy)/code_review(?:\([^)]*\))?\s*(=|!=)\s*(pass|fail)", c) for c in conds):
                cr_answer_files.append(fpath)
                break

    def _allowed_on_files(th: FindingThread, target_files: Sequence[str], require_all_files_have_list: bool) -> bool:
        if not target_files:
            return False
        any_list_found = False
        for fp in target_files:
            file_lists: List[List[str]] = []
            for r in file_rules_map.get(fp, []):
                lst = _eval_resolution_list_for_rule(r, th.classifier, th.severity, pr, approved_by_set)
                if lst is not None:
                    file_lists.append(lst)
            if not file_lists:
                if require_all_files_have_list:
                    return False
                continue
            any_list_found = True
            for lst in file_lists:
                has_write = (
                    (th.resolved_by in pr.write_access_bots if th.resolved_by_bot else th.resolved_by in pr.write_access_users)
                    or th.resolved_by_claude_app
                )
                if not _account_in_people_spec(
                    th.resolved_by or "",
                    th.resolved_by_bot,
                    th.resolved_by_claude_app,
                    lst,
                    pr,
                    has_write,
                    approved_by_set,
                ):
                    return False
        return any_list_found

    def _resolve_counts_for_severity(th: FindingThread) -> bool:
        if not th.is_resolved:
            return False
        # Classifier's own run closes its own finding under any list incl. nobody (resolves.md:13, classifiers.md:237)
        if th.resolved_by_classifier_run:
            if _canonical_builtin_name(th.classifier) == "claude/code_review":
                cr = _lookup_classifier_outcome(pr.classifier_outcomes, "claude/code_review", "claude/code_review")
                if cr and cr.status == "complete" and cr.completed_at >= th.resolved_at:
                    return True
                # Otherwise falls through to Claude App list check
            else:
                return th.classifier_read_full_diff

        # Edited/deleted first comment trap: no list clears failed review; reopen if not on high list
        # Claude App on repo/ classifier never counts via list
        if th.resolved_by_claude_app and _canonical_builtin_name(th.classifier) != "claude/code_review":
            return False

        # Opening bot push rule (resolves.md:14)
        if (
            th.resolved_by_bot
            and not th.resolved_by_claude_app
            and pr.opener_is_bot
            and th.resolved_by == pr.opener
            and pr.latest_commit_pusher != pr.opener
        ):
            notes.append(f"Thread {th.finding_id}: opening bot resolve ignored (did not push latest commit)")
            return False

        # Scope: finding's own file if covered & still in PR; else all covered files (resolves.md:13)
        if th.file_path and th.file_path in file_rules_map:
            return _allowed_on_files(th, [th.file_path], require_all_files_have_list=False)
        return _allowed_on_files(th, all_covered_files, require_all_files_have_list=True)

    # Track worst open severity per classifier
    worst_sev: Dict[str, str] = {}
    cr_blocking_open_or_unclearable = False
    cr_any_resolved_by_policy = False
    cr_outcome = _lookup_classifier_outcome(pr.classifier_outcomes, "claude/code_review", "claude/code_review")
    cr_failed = bool(cr_outcome and cr_outcome.status == "complete" and cr_outcome.default_output == "fail")

    for th in pr.threads:
        counts_sev = _resolve_counts_for_severity(th)
        if th.is_resolved and not counts_sev:
            if th.has_thread:
                threads_to_reopen.append(th.finding_id)
        if not counts_sev:
            canon_cls = _canonical_builtin_name(th.classifier)
            cur = worst_sev.get(canon_cls, "none")
            if SEVERITY_ORDER[th.severity] > SEVERITY_ORDER[cur]:
                worst_sev[canon_cls] = th.severity

        # For failed CR -> pass transition
        if _canonical_builtin_name(th.classifier) == "claude/code_review" and cr_failed and not th.is_nit:
            if th.first_comment_edited_or_deleted:
                # What no resolve clears #3: edited/deleted first comment NEVER clears failed review
                cr_blocking_open_or_unclearable = True
                notes.append(f"Thread {th.finding_id}: first comment edited/deleted — does not unblock failed review")
                if th.is_resolved:
                    # Reopen if resolver not on 'high' list
                    high_probe = copy.copy(th)
                    high_probe.severity = "high"
                    if not _allowed_on_files(high_probe, [th.file_path] if (th.file_path in file_rules_map) else all_covered_files, require_all_files_have_list=False):
                        if th.finding_id not in threads_to_reopen:
                            threads_to_reopen.append(th.finding_id)
            elif not th.has_thread and not (th.is_resolved and th.via_command_resolve and counts_sev):
                # What no resolve clears #2: no thread unless closed via @claude approvals resolve
                cr_blocking_open_or_unclearable = True
            elif not counts_sev:
                cr_blocking_open_or_unclearable = True
            else:
                # Must ALSO be allowed across EVERY changed file under a rule comparing CR answer (resolves.md:13)
                if not th.resolved_by_classifier_run:
                    if cr_answer_files and not _allowed_on_files(th, cr_answer_files, require_all_files_have_list=True):
                        cr_blocking_open_or_unclearable = True
                        notes.append(f"Thread {th.finding_id}: the failed review still stands (resolver not allowed on all CR-answer files)")
                    else:
                        cr_any_resolved_by_policy = True

    cr_override: Optional[str] = None
    if cr_failed:
        if pr.cross_pr_cr_failed_same_commit:
            # What no resolve clears #4
            cr_override = "fail"
            notes.append("Failed review from another base/PR on same commit cannot be cleared by resolve")
        elif not cr_blocking_open_or_unclearable and cr_any_resolved_by_policy:
            cr_override = "pass"
            notes.append("failed review, blocking findings resolved per policy")

    return worst_sev, cr_override, threads_to_reopen, notes


def _eval_condition(
    expr: Union[bool, str],
    pr: PullRequestContext,
    rule: Rule,
    rule_files: Set[str],
    effective_severities: Dict[str, str],
    approved_by_set: Set[str],
    cr_answer_override: Optional[str] = None,
    force_cr_fail: bool = False,
    diff_rating_override: Optional[str] = None,
    finding_severity: Optional[str] = None,
    in_reuse: bool = False,
    in_resolution: bool = False,
) -> TriState:
    if isinstance(expr, bool):
        return TriState.TRUE if expr else TriState.FALSE
    ast = ConditionParser(expr, in_reuse=in_reuse, in_resolution=in_resolution).parse()

    def _eval(node: _Node) -> TriState:
        if node.kind == "AND":
            states = [_eval(c) for c in node.args]
            if TriState.FALSE in states:
                return TriState.FALSE
            if all(s == TriState.TRUE for s in states):
                return TriState.TRUE
            for pref in (TriState.RUNNING, TriState.INDETERMINATE, TriState.NO_RESULT):
                if pref in states:
                    return pref
            return TriState.NO_RESULT
        if node.kind == "OR":
            states = [_eval(c) for c in node.args]
            if TriState.TRUE in states:
                return TriState.TRUE
            if all(s == TriState.FALSE for s in states):
                return TriState.FALSE
            for pref in (TriState.RUNNING, TriState.INDETERMINATE, TriState.NO_RESULT):
                if pref in states:
                    return pref
            return TriState.NO_RESULT

        quant, lhs, op, rhs = node.args

        # 1. Numeric count facts
        count_map = {
            "pr/files_changed": len(pr.changed_files),
            "pr/files_added": sum(1 for f in pr.changed_files if f.status in ("added", "renamed")),
            "pr/files_removed": sum(1 for f in pr.changed_files if f.status in ("removed", "renamed")),
            "pr/diff_lines": (
                10**12 if any(f.is_binary or f.mode_changed for f in pr.changed_files)
                else sum(f.diff_lines for f in pr.changed_files)
            ),
            "rule/files_changed": len(rule_files),
            "rule/files_added": sum(1 for f in pr.changed_files if f.path in rule_files and f.status in ("added", "renamed")),
            "rule/files_removed": sum(1 for f in pr.changed_files if f.path in rule_files and f.status in ("removed", "renamed")),
        }
        if lhs in count_map:
            lval = count_map[lhs]
            if isinstance(rhs, tuple) and rhs[0] == "int":
                rval = rhs[1]
            elif isinstance(rhs, tuple) and rhs[0] == "bare" and rhs[1] in count_map:
                rval = count_map[rhs[1]]
            else:
                raise PolicyError(f"Invalid count RHS for {lhs}: {rhs!r}")
            return TriState.TRUE if _compare(op, lval, rval) else TriState.FALSE

        # 2. Visibility / base / finding severity
        if lhs == "settings/repo_visibility":
            rval = rhs[1]
            return TriState.TRUE if _compare(op, pr.repo_visibility, rval) else TriState.FALSE

        if lhs == "pr/base":
            pats = [x[1] for x in rhs] if isinstance(rhs, list) else [rhs[1]]
            matched = any(match_single_glob(p, pr.base_branch) for p in pats)
            return TriState.TRUE if (matched if op == "=" else not matched) else TriState.FALSE

        if lhs == "finding/severity":
            sev = finding_severity or "critical"  # lost severity reads critical (explain.md:155)
            return TriState.TRUE if _compare(op, SEVERITY_ORDER[sev], SEVERITY_ORDER[rhs[1]]) else TriState.FALSE

        # 3. People facts
        def _rhs_to_spec(val: Any) -> List[str]:
            seq = val if isinstance(val, list) else [val]
            return [x[1] for x in seq]

        if lhs == "pr/opened_by":
            spec = _rhs_to_spec(rhs)
            has_w = pr.opener in (pr.write_access_bots if pr.opener_is_bot else pr.write_access_users)
            m = _account_in_people_spec(pr.opener, pr.opener_is_bot, pr.opener_is_claude_app, spec, pr, has_w, approved_by_set)
            return TriState.TRUE if (m if op == "=" else not m) else TriState.FALSE

        if lhs == "pr/authors":
            if pr.authors_indeterminate:
                return TriState.INDETERMINATE
            spec = _rhs_to_spec(rhs)
            if not pr.all_authors:
                return TriState.FALSE if op == "=" else TriState.TRUE
            results = []
            for acc in pr.all_authors:
                is_b = acc in pr.write_access_bots or acc in CLAUDE_APP_BOTS or (acc == pr.opener and pr.opener_is_bot)
                is_c = acc in CLAUDE_APP_BOTS
                has_w = acc in (pr.write_access_bots if is_b else pr.write_access_users)
                m = _account_in_people_spec(acc, is_b, is_c, spec, pr, has_w, approved_by_set)
                results.append(m if op == "=" else not m)
            ok = all(results) if quant == "ALL" else any(results)
            return TriState.TRUE if ok else TriState.FALSE

        if lhs == "pr/approved_by":
            if rhs == ("bare", "empty"):
                is_empty = len(approved_by_set) == 0
                return TriState.TRUE if (is_empty if op == "=" else not is_empty) else TriState.FALSE
            spec = _rhs_to_spec(rhs)
            if not approved_by_set:
                return TriState.FALSE if op == "=" else TriState.TRUE
            results = [
                (_account_in_people_spec(acc, False, False, spec, pr, True, approved_by_set) if op == "="
                 else not _account_in_people_spec(acc, False, False, spec, pr, True, approved_by_set))
                for acc in approved_by_set
            ]
            ok = all(results) if quant == "ALL" else any(results)
            return TriState.TRUE if ok else TriState.FALSE

        # 4. claude/diff or agy/diff (only in reuse)
        if _canonical_builtin_name(lhs) == "claude/diff":
            rating = diff_rating_override
            if rating is None:
                return TriState.FALSE
            return TriState.TRUE if _compare(op, DIFF_ORDER[rating], DIFF_ORDER[rhs[1]]) else TriState.FALSE

        # 5. Classifiers (claude/code_review, agy/code_review, repo/<name>, org/<name>)
        is_sev = lhs.endswith(".severity")
        base_call = lhs[:-9] if is_sev else lhs
        out_field: Optional[str] = None
        if not is_sev and "." in base_call.split(")")[-1]:
            parts = base_call.rsplit(".", 1)
            base_call, out_field = parts[0], parts[1]
        base_name = _canonical_builtin_name(_strip_classifier_call(base_call))

        # Look up outcome (call-specific or bare, supporting agy/ and claude/ aliases)
        outcome = _lookup_classifier_outcome(pr.classifier_outcomes, base_call, base_name)

        # Cross-PR fail propagation for claude/code_review takes precedence over = error / = incomplete (SKILL.md:312, explain.md:36)
        if base_name == "claude/code_review" and force_cr_fail and not is_sev:
            if isinstance(rhs, tuple) and rhs[0] == "bare" and rhs[1] in ("error", "incomplete"):
                return TriState.FALSE
            return TriState.TRUE if _compare(op, "fail", rhs[1]) else TriState.FALSE

        # Special error / incomplete matching
        if isinstance(rhs, tuple) and rhs[0] == "bare" and rhs[1] in ("error", "incomplete"):
            if outcome is None:
                return TriState.NO_RESULT
            if outcome.status == "running":
                return TriState.RUNNING
            if outcome.status == "dropped":
                # Neither error nor incomplete catches dropped runs (classifiers.md:338)
                return TriState.NO_RESULT
            return TriState.TRUE if outcome.status == rhs[1] else TriState.FALSE

        if is_sev:
            # .severity exception: still evaluates if threads exist even when CR has no result (explain.md:36)
            sev = effective_severities.get(base_name)
            if sev is None:
                if outcome is None:
                    return TriState.NO_RESULT
                if outcome.status == "running":
                    return TriState.RUNNING
                if outcome.status != "complete":
                    return TriState.NO_RESULT
                sev = "none"
            return TriState.TRUE if _compare(op, SEVERITY_ORDER[sev], SEVERITY_ORDER[rhs[1]]) else TriState.FALSE

        if outcome is None:
            return TriState.NO_RESULT
        if outcome.status == "running":
            return TriState.RUNNING
        if outcome.status != "complete":
            return TriState.NO_RESULT

        # Check Code Review required level (explain.md:188)
        if base_name == "claude/code_review":
            m_lvl = re.search(r"level=(quick|standard|deep)", base_call)
            if m_lvl:
                req_lvl = m_lvl.group(1)
                if outcome.review_level is None or REVIEW_LEVEL_ORDER[outcome.review_level] < REVIEW_LEVEL_ORDER[req_lvl]:
                    return TriState.NO_RESULT

        actual = outcome.outputs.get(out_field) if out_field else outcome.default_output
        if base_name == "claude/code_review" and cr_answer_override is not None:
            actual = cr_answer_override
        if actual is None:
            return TriState.NO_RESULT

        rval = rhs[1]
        if isinstance(actual, int) and isinstance(rval, int):
            return TriState.TRUE if _compare(op, actual, rval) else TriState.FALSE
        if actual in SEVERITY_ORDER and rval in SEVERITY_ORDER:
            return TriState.TRUE if _compare(op, SEVERITY_ORDER[actual], SEVERITY_ORDER[rval]) else TriState.FALSE
        # Generic ordinal ordering if outcome provides scale
        scale = outcome.outputs.get("__ordinal_scale__")
        if isinstance(scale, list) and actual in scale and rval in scale:
            return TriState.TRUE if _compare(op, scale.index(actual), scale.index(rval)) else TriState.FALSE
        return TriState.TRUE if _compare(op, actual, rval) else TriState.FALSE

    return _eval(ast)


def _rule_could_count_person(rule: Rule, account: str, pr: PullRequestContext) -> bool:
    """explain.md:194: a rule could count whoever its positive items name, even if excluded by '!'."""
    if not rule.verdict or not rule.verdict.seats:
        return False
    for s in rule.verdict.seats:
        for item in s.from_spec:
            if item.startswith("!"):
                continue
            if item in ("humans", "everyone", "pr/authors", "pr/opened_by"):
                return True
            if item == account:
                return True
            if "/" in item:
                # Unknown/unreadable team -> conservatively could count anyone
                if item not in pr.teams or account in pr.teams[item]:
                    return True
    return False


def evaluate_pr(
    pr: PullRequestContext,
    policy_files: Sequence[PolicyFile],
) -> EvaluationResult:
    """
    Complete 8-Step Claude Approvals v1 evaluation engine (explain.md:22-51).
    """
    notes: List[str] = []

    # ---- STEP 1: Draft gate, scale limits & rename expansion ----
    if pr.is_draft and not pr.claude_approved_head:
        return EvaluationResult("NO_CHECK", "Draft pull request not evaluated", "none", False)

    if (
        len(pr.changed_files) >= MAX_PR_CHANGED_FILES
        or pr.policy_tree_files_count > MAX_POLICY_TREE_FILES
        or pr.policy_tree_bytes > MAX_POLICY_TREE_BYTES
    ):
        return EvaluationResult("RED", "Change too large to evaluate", "blocks", False)

    effective_files: List[Tuple[str, ChangedFile]] = []
    for cf in pr.changed_files:
        effective_files.append((cf.path, cf))
        if cf.previous_path and cf.previous_path != cf.path:
            effective_files.append((cf.previous_path, cf))

    # Build directory lookup for policy files (org policy sits above root)
    by_dir: Dict[str, PolicyFile] = {}
    org_policy: Optional[PolicyFile] = None
    for pf in policy_files:
        if pf.is_org_policy:
            org_policy = pf
        else:
            by_dir[pf.directory] = pf

    def _chain_bottom_up(path: str) -> List[PolicyFile]:
        chain: List[PolicyFile] = []
        parts = path.strip("/").split("/")[:-1]
        for i in range(len(parts), -1, -1):
            d = "/".join(parts[:i])
            if d in by_dir:
                chain.append(by_dir[d])
        if org_policy is not None:
            chain.append(org_policy)
        return chain

    # ---- STEP 2 & 3: Per-file deciding policy file & active rules ----
    file_rules_map: Dict[str, List[Rule]] = {}
    rule_matched_files: Dict[str, Set[str]] = {}
    uncovered_files: Set[str] = set()
    all_if_false_files: Set[str] = set()
    own_if_unresolved = False
    any_enforcing_verdict = False

    # Pre-compute current direct approvals (humans with write access on current diff, not authors)
    direct_approved_by: Set[str] = {
        r.reviewer
        for r in pr.reviews
        if r.state == "APPROVED"
        and not r.is_bot
        and r.commit_sha == pr.head_sha
        and r.reviewer in pr.write_access_users
        and r.reviewer not in pr.all_authors
        and not r.dismissed_by_github_on_push
        and r.dismissed_by_human is None
    }

    for fpath, _cf in effective_files:
        chain = _chain_bottom_up(fpath)
        deciding_idx: Optional[int] = None
        deciding_rules: List[Rule] = []
        matched_any_ignoring_if = False

        # Check top-down for any nested: bypass rule first (org.md:38-40)
        # An upper nested: inherit is NEVER skipped by a lower nested: bypass.
        bypass_idx: Optional[int] = None
        bypass_rules: List[Rule] = []
        for rev_idx in range(len(chain) - 1, -1, -1):
            pf = chain[rev_idx]
            if pf.mode == "observe":
                continue
            for r in pf.rules:
                if r.mode == "enforce" and r.nested == "bypass" and r.verdict is not None:
                    if match_rule_paths(r.paths, fpath, pf.directory, pr.repo_name, pf.is_org_policy):
                        st = _eval_condition(r.if_expr, pr, r, {fpath}, {}, direct_approved_by)
                        if st == TriState.TRUE:
                            bypass_idx = rev_idx
                            bypass_rules.append(r)
            if bypass_idx is not None:
                break

        if bypass_idx is not None:
            applied = list(bypass_rules)
            # Keep same-file nested: inherit and all strictly upper nested: inherit rules
            for upper_idx in range(bypass_idx, len(chain)):
                upf = chain[upper_idx]
                if upf.mode == "observe":
                    continue
                for r in upf.rules:
                    if r.mode == "enforce" and r.nested == "inherit" and match_rule_paths(
                        r.paths, fpath, upf.directory, pr.repo_name, upf.is_org_policy
                    ):
                        if _eval_condition(r.if_expr, pr, r, {fpath}, {}, direct_approved_by) == TriState.TRUE:
                            applied.append(r)
        else:
            for idx, pf in enumerate(chain):
                if pf.mode == "observe":
                    continue
                matched_verdict = [
                    r for r in pf.rules
                    if r.mode == "enforce" and r.verdict is not None
                    and match_rule_paths(r.paths, fpath, pf.directory, pr.repo_name, pf.is_org_policy)
                ]
                if matched_verdict:
                    matched_any_ignoring_if = True
                    active: List[Rule] = []
                    for r in matched_verdict:
                        st = _eval_condition(r.if_expr, pr, r, {fpath}, {}, direct_approved_by)
                        if st == TriState.TRUE:
                            active.append(r)
                        elif st in (TriState.NO_RESULT, TriState.RUNNING):
                            own_if_unresolved = True
                    if active:
                        deciding_idx = idx
                        deciding_rules = active
                        # Also collect verdict-less rules (findings/advisory) in deciding file matching fpath
                        for r in pf.rules:
                            if r.mode == "enforce" and r.verdict is None and match_rule_paths(
                                r.paths, fpath, pf.directory, pr.repo_name, pf.is_org_policy
                            ):
                                if _eval_condition(r.if_expr, pr, r, {fpath}, {}, direct_approved_by) == TriState.TRUE:
                                    deciding_rules.append(r)
                        break

            # Add upper nested: inherit rules
            applied = list(deciding_rules)
            start_upper = (deciding_idx + 1) if deciding_idx is not None else 0
            for upper_idx in range(start_upper, len(chain)):
                upf = chain[upper_idx]
                if upf.mode == "observe":
                    continue
                for r in upf.rules:
                    if r.mode == "enforce" and r.nested == "inherit" and match_rule_paths(
                        r.paths, fpath, upf.directory, pr.repo_name, upf.is_org_policy
                    ):
                        st = _eval_condition(r.if_expr, pr, r, {fpath}, {}, direct_approved_by)
                        if st == TriState.TRUE:
                            applied.append(r)
                        elif st in (TriState.NO_RESULT, TriState.RUNNING):
                            own_if_unresolved = True

        has_verdict_applied = any(r.verdict is not None for r in applied)
        if has_verdict_applied:
            file_rules_map[fpath] = applied
            any_enforcing_verdict = True
            for r in applied:
                rule_matched_files.setdefault(r.rule_id, set()).add(fpath)
        elif matched_any_ignoring_if and not own_if_unresolved:
            all_if_false_files.add(fpath)
        else:
            uncovered_files.add(fpath)

    # Check rename between covered and uncovered path (explain.md:74-75)
    for cf in pr.changed_files:
        if cf.previous_path and cf.previous_path != cf.path:
            c1 = cf.path in file_rules_map
            c2 = cf.previous_path in file_rules_map
            if c1 != c2:
                return EvaluationResult("RED", "Did not run: a file moved in or out of policy", "blocks", False)

    if own_if_unresolved:
        return EvaluationResult("RED", "Classifier in rule's own if had no result", "blocks", False)

    protected_paths = {
        fpath for fpath, cf in effective_files
        if is_protected_path(fpath, cf.is_symlink, cf.is_submodule)
    }
    protected_uncovered = (uncovered_files | all_if_false_files) & protected_paths

    if all_if_false_files - protected_uncovered:
        return EvaluationResult("RED", "No rule applies to changed file(s)", "blocks", False)

    if not file_rules_map and not protected_uncovered:
        return EvaluationResult("NEUTRAL", "Nothing ran, not blocking: no file is covered", "none", False)

    # ---- Thread Resolve Evaluation ----
    effective_sevs, cr_override, threads_to_reopen, resolve_notes = evaluate_thread_resolves(
        pr, file_rules_map, direct_approved_by
    )
    notes.extend(resolve_notes)

    # ---- STEP 4: Pick each rule's verdict (with override short-circuit & fail-closed fallback) ----
    unique_verdict_rules: Dict[str, Rule] = {}
    for rlist in file_rules_map.values():
        for r in rlist:
            if r.verdict is not None:
                unique_verdict_rules[r.rule_id] = r

    def _overlay(base: Verdict, patch: Optional[Dict[str, Any]]) -> Verdict:
        if not patch:
            return copy.deepcopy(base)
        out = copy.deepcopy(base)
        if "claude" in patch:
            out.claude = patch["claude"]
            if out.claude == "blocks":
                out.seats = None
        if "seats" in patch:
            loader = PolicyLoader()
            parsed = loader._parse_verdict({"claude": out.claude, "seats": patch["seats"]}, is_override=True)
            out.seats = parsed.seats
        if "max_age" in patch:
            out.max_age_secs = None if patch["max_age"] == "unset" else parse_duration_secs(patch["max_age"])
        return out

    def _eval_rule_verdicts(rule: Rule, force_cr_fail: bool = False) -> Tuple[Verdict, bool, List[Verdict], bool]:
        """Returns (chosen_verdict, is_waiting, conservative_extra_verdicts, blocked_on_no_result_below)."""
        assert rule.verdict is not None
        rfiles = rule_matched_files.get(rule.rule_id, set())
        chosen = copy.deepcopy(rule.verdict)
        waiting = False
        extras: List[Verdict] = []
        no_result_blocks_below = False

        for idx, ov in enumerate(rule.overrides):
            st = _eval_condition(
                ov.if_expr, pr, rule, rfiles, effective_sevs, direct_approved_by,
                cr_answer_override=cr_override, force_cr_fail=force_cr_fail,
            )
            if st == TriState.FALSE:
                continue
            if st == TriState.TRUE:
                chosen = _overlay(chosen, ov.verdict_patch)
                break
            if st == TriState.RUNNING:
                waiting = True
                extras.append(_overlay(chosen, ov.verdict_patch))
                continue
            if st == TriState.INDETERMINATE:
                # Conservative: hold rule to its own verdict AND all still-possible overrides (explain.md:186)
                extras.append(_overlay(chosen, ov.verdict_patch))
                continue
            # TriState.NO_RESULT -> STOP reading overrides, fall back to rule's own verdict! (explain.md:36)
            for tail in rule.overrides[idx:]:
                if tail.verdict_patch and tail.verdict_patch.get("claude") == "blocks":
                    no_result_blocks_below = True
            break
        return chosen, waiting, extras, no_result_blocks_below

    picked_verdicts: List[Verdict] = []
    all_waiting = False
    pending_possible: List[Verdict] = []
    any_no_result_blocks_below = False

    cr_out = pr.classifier_outcomes.get("claude/code_review")
    cr_has_no_local_result = cr_out is None or cr_out.status in ("error", "incomplete", "dropped")

    for r in unique_verdict_rules.values():
        v1, w1, ex1, blk1 = _eval_rule_verdicts(r, force_cr_fail=False)
        picked_verdicts.append(v1)
        all_waiting = all_waiting or w1
        pending_possible.extend(ex1)
        any_no_result_blocks_below = any_no_result_blocks_below or blk1
        # Cross-PR fail propagation: also evaluate with CR = fail and take stricter outcome (explain.md:36)
        if pr.cross_pr_cr_failed_same_commit and cr_has_no_local_result:
            v2, _, ex2, _ = _eval_rule_verdicts(r, force_cr_fail=True)
            picked_verdicts.append(v2)
            pending_possible.extend(ex2)

    # ---- STEP 5: Combine strictest claude & all required seat sets ----
    combined_claude = "approves"
    required_sets: List[Tuple[SeatSet, Optional[Rule], bool]] = []  # (set, owning_rule, no_bots)
    shortest_max_age: Optional[int] = None

    for v in picked_verdicts + pending_possible:
        if v.max_age_secs is not None:
            shortest_max_age = v.max_age_secs if shortest_max_age is None else min(shortest_max_age, v.max_age_secs)

    for v in picked_verdicts:
        if CLAUDE_RANK[v.claude] > CLAUDE_RANK[combined_claude]:
            combined_claude = v.claude

    # Associate seat sets with their owning rules for non-humans diff overlap checks
    for r in unique_verdict_rules.values():
        v, _, ex, _ = _eval_rule_verdicts(r, force_cr_fail=False)
        for vv in [v] + ex:
            if vv.seats:
                for s in vv.seats:
                    required_sets.append((s, r, False))

    # Protected files require at least 1 human (no bot) when any enforcing verdict applies
    if protected_paths and any_enforcing_verdict:
        required_sets.append((SeatSet(count=1, from_spec=["humans"]), None, True))

    # Downgrade approves -> comments for symlinks, submodules, .gitattributes, uncovered files, Claude-authored PRs
    has_downgrade_file = any(
        cf.is_symlink or cf.is_submodule or cf.path.endswith(".gitattributes")
        for _, cf in effective_files
    )
    if (
        has_downgrade_file
        or len(uncovered_files) > 0
        or len(protected_uncovered) > 0
        or pr.opener_is_claude_app
    ):
        if combined_claude == "approves":
            combined_claude = "comments"

    # ---- STEP 6: Fill seats (Author Seat + Valid Approvals + @claude approve + reuse) ----
    # 6a. Author seat (explain.md:43)
    latest_rev_by_user: Dict[str, ReviewRecord] = {}
    for rev in sorted(pr.reviews, key=lambda x: x.submitted_at):
        if rev.dismissed_by_human is None:
            latest_rev_by_user[rev.reviewer] = rev

    author_seat_holders: Set[str] = set()
    candidate_holder: Optional[str] = None
    candidate_is_bot = False
    if pr.latest_commit_is_first_commit:
        candidate_holder = pr.opener
        candidate_is_bot = pr.opener_is_bot
    else:
        age = pr.now - pr.latest_commit_pushed_at
        if (
            pr.latest_commit_author == pr.latest_commit_pusher
            and pr.latest_commit_author
            and age <= AUTHOR_SEAT_MAX_AGE_SECS
        ):
            candidate_holder = pr.latest_commit_author
            candidate_is_bot = pr.opener_is_bot and candidate_holder == pr.opener
        elif (
            pr.host == "github.com"
            and pr.latest_commit_claude_hosted_verified
            and pr.latest_commit_pusher == pr.opener
            and not protected_paths
        ):
            candidate_holder = pr.opener
            candidate_is_bot = pr.opener_is_bot

    if candidate_holder:
        # Strip if Claude App (never holds author seat)
        if candidate_holder in CLAUDE_APP_BOTS or (candidate_holder == pr.opener and pr.opener_is_claude_app):
            candidate_holder = None
        # Strip if protected file + third party pushed
        elif protected_paths and pr.third_party_pushed and pr.opener in pr.write_access_users:
            candidate_holder = None
        # Strip if bot did not both open PR and push latest commit
        elif candidate_is_bot and not (candidate_holder == pr.opener and pr.latest_commit_pusher == pr.opener):
            candidate_holder = None
        # Strip if latest review since push is CHANGES_REQUESTED
        elif (
            candidate_holder in latest_rev_by_user
            and latest_rev_by_user[candidate_holder].state == "CHANGES_REQUESTED"
            and latest_rev_by_user[candidate_holder].submitted_at >= pr.latest_commit_pushed_at
        ):
            candidate_holder = None

    if candidate_holder:
        author_seat_holders.add(candidate_holder)

    # Check if reuse.seats keeps past author seat holders & older approvals
    def _approval_kept_by_reuse(reviewer: str, rev_commit_sha: str, is_dismissed_by_push: bool) -> bool:
        if any_no_result_blocks_below:
            return False
        if not pr.files_changed_since_last_push:
            return not is_dismissed_by_push
        rating = pr.diff_rating_by_approval_sha.get(rev_commit_sha, pr.diff_rating_vs_last_eval)
        if pr.push_has_new_ci_or_build_file or pr.push_has_unratable_diff:
            rating = None
        # All-or-nothing across every rule on files changed since that could count this person (explain.md:194)
        checked_any = False
        for fp in pr.files_changed_since_last_push:
            for r in file_rules_map.get(fp, []):
                if not _rule_could_count_person(r, reviewer, pr):
                    continue
                checked_any = True
                if not r.reuse or "seats" not in r.reuse:
                    return False
                seats_cond = r.reuse["seats"]
                if seats_cond is False:
                    return False
                if seats_cond is True:
                    if pr.is_fork:
                        return False
                    continue
                st = _eval_condition(
                    seats_cond, pr, r, rule_matched_files.get(r.rule_id, set()),
                    effective_sevs, direct_approved_by, diff_rating_override=rating, in_reuse=True
                )
                if st != TriState.TRUE:
                    return False
        return checked_any

    # Past author seat holders kept under reuse.seats (tune.md:221)
    for past_holder in pr.past_author_seat_holders:
        if _approval_kept_by_reuse(past_holder, "past_author_commit", False):
            author_seat_holders.add(past_holder)

    # Valid approvals
    valid_reviews: List[ReviewRecord] = []
    for rev in pr.reviews:
        if rev.state != "APPROVED" or rev.dismissed_by_human is not None:
            continue
        if rev.via_comment_approve:
            if rev.is_bot or rev.comment_edited_or_hidden:
                continue
            if pr.is_fork and not rev.comment_had_full_sha:
                continue
            if (pr.is_fork or pr.opener not in pr.write_access_users):
                if (rev.submitted_at - rev.push_timestamp) < FORK_APPROVE_COMMENT_MIN_DELAY_SECS:
                    notes.append(f"@claude approve by {rev.reviewer} rejected (<10s after push on fork/untrusted PR)")
                    continue
        has_w = rev.reviewer in (pr.write_access_bots if rev.is_bot else pr.write_access_users)
        if not has_w:
            continue
        if rev.commit_sha == pr.head_sha and not rev.dismissed_by_github_on_push:
            valid_reviews.append(rev)
        elif _approval_kept_by_reuse(rev.reviewer, rev.commit_sha, rev.dismissed_by_github_on_push):
            valid_reviews.append(rev)

    # Fill each seat set
    missing_seats: List[str] = []
    for sset, owning_rule, no_bots in required_sets:
        # Check if `!pr/authors` is present and authors are indeterminate (explain.md:59)
        if pr.authors_indeterminate and any(x == "!pr/authors" for x in sset.from_spec):
            missing_seats.append("Cannot tell who wrote this change")
            continue

        filled_by: Set[str] = set()
        # Author seat holders
        for holder in author_seat_holders:
            is_b = holder in pr.write_access_bots or (holder == pr.opener and pr.opener_is_bot)
            if no_bots and is_b:
                continue
            has_w = holder in (pr.write_access_bots if is_b else pr.write_access_users)
            if _account_in_people_spec(holder, is_b, False, sset.from_spec, pr, has_w, direct_approved_by):
                filled_by.add(holder)

        # Approvals
        is_pure_humans = sset.from_spec == ["humans"]
        for rev in valid_reviews:
            if no_bots and rev.is_bot:
                continue
            # Non-humans set kept-approval file overlap check (tune.md:220, explain.md:197)
            if not is_pure_humans and rev.commit_sha != pr.head_sha and owning_rule is not None:
                rfiles = rule_matched_files.get(owning_rule.rule_id, set())
                if not (rev.approved_diff_files & rfiles):
                    continue
            if _account_in_people_spec(
                rev.reviewer, rev.is_bot, rev.is_claude_app, sset.from_spec, pr, True, direct_approved_by
            ):
                filled_by.add(rev.reviewer)

        # If every rule says approves and set admits bot:claude, Claude fills 1 seat during evaluation (explain.md:48)
        if combined_claude == "approves" and not no_bots:
            if _account_in_people_spec("claude", True, True, sset.from_spec, pr, True, direct_approved_by):
                filled_by.add("bot:claude")

        if len(filled_by) < sset.count:
            missing_seats.append(f"need {sset.count - len(filled_by)} more from {sset.from_spec}")

    # Added reviewers from classifiers with tools: [reviewers] (classifiers.md:250-253)
    for cname, cout in pr.classifier_outcomes.items():
        if cout.status == "complete" and cout.added_reviewers:
            for req_rev in cout.added_reviewers:
                # Must be fresh approval on head_sha, not opener/latest author/pusher, not reuse
                ok = any(
                    r.state == "APPROVED"
                    and r.commit_sha == pr.head_sha
                    and not r.dismissed_by_github_on_push
                    and r.dismissed_by_human is None
                    and r.reviewer not in {pr.opener, pr.latest_commit_author, pr.latest_commit_pusher}
                    and (r.reviewer == req_rev or r.reviewer in pr.teams.get(req_rev, set()))
                    for r in pr.reviews
                )
                if not ok:
                    missing_seats.append(f"added reviewer {req_rev} (from {cname})")

    # ---- STEP 7 & 8: Final Check Conclusion & Claude Approval ----
    if combined_claude == "blocks":
        return EvaluationResult("RED", "Held by policy block", "blocks", False, missing_seats, notes, threads_to_reopen)

    # Check max_age & 83-day hard cap (explain.md:146)
    oldest_result_ts = pr.first_evaluated_at
    for cout in pr.classifier_outcomes.values():
        if cout.status == "complete" and cout.completed_at > 0:
            oldest_result_ts = min(oldest_result_ts, cout.completed_at)
    result_age = pr.now - oldest_result_ts

    if shortest_max_age is not None and result_age > shortest_max_age:
        return EvaluationResult("RED", "Results are older than the policy allows", "comments", False, missing_seats, notes, threads_to_reopen)

    # Active changes requested by write-access human
    for reviewer, rev in latest_rev_by_user.items():
        if rev.state == "CHANGES_REQUESTED" and not rev.is_bot and reviewer in pr.write_access_users:
            return EvaluationResult("RED", f"Changes requested by {reviewer}", "comments", False, missing_seats, notes, threads_to_reopen)

    # Fork / non-write opener extra human approval gate (explain.md:47)
    outsider_gate_ok = True
    if pr.is_fork or (not pr.opener_is_bot and pr.opener not in pr.write_access_users):
        outsider_gate_ok = any(
            r.state == "APPROVED"
            and not r.is_bot
            and r.commit_sha == pr.head_sha
            and r.reviewer in pr.write_access_users
            and r.reviewer != pr.opener
            and r.dismissed_by_human is None
            for r in valid_reviews
        )
        if not outsider_gate_ok:
            missing_seats.append("fork/untrusted PR requires non-opener write-access human approval on latest commit")

    if not missing_seats and outsider_gate_ok:
        if combined_claude == "approves" and not all_waiting:
            if result_age > MAX_MAX_AGE_SECS:
                return EvaluationResult("RED", "Review expired", "comments", False, [], notes, threads_to_reopen)
            return EvaluationResult("GREEN", "Approved by Claude", "approves", True, [], notes, threads_to_reopen)
        if not all_waiting:
            return EvaluationResult("GREEN", "Passed; no approval from Claude", combined_claude, False, [], notes, threads_to_reopen)

    if all_waiting:
        return EvaluationResult("IN_PROGRESS", "Waiting for classifiers", combined_claude, False, missing_seats, notes, threads_to_reopen)

    if any("Cannot tell who wrote this change" in m for m in missing_seats):
        return EvaluationResult("RED", "Cannot tell who wrote this change", combined_claude, False, missing_seats, notes, threads_to_reopen)

    return EvaluationResult("RED", "Waiting on human review", combined_claude, False, missing_seats, notes, threads_to_reopen)


# ============================================================================
# 6. CLASSIFIER CALL MERGER & DIFF-COMPLETENESS ENFORCER (classifiers.md:184-205,325-338)
# ============================================================================

@dataclass
class InputDef:
    name: str
    default: Any
    merge: str = "unset"                     # right | left | list | max | min | unset
    values: Optional[List[str]] = None
    min_val: Optional[int] = None
    max_val: Optional[int] = None


@dataclass
class ClassifierDef:
    name: str
    inputs: Dict[str, InputDef] = field(default_factory=dict)
    tools: Set[str] = field(default_factory=set)


class ClassifierCallMerger:
    """Merges classifier calls across all matching rules before execution (classifiers.md:190-204)."""

    def merge_calls(
        self, cdef: ClassifierDef, raw_calls: Sequence[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if not raw_calls:
            return []
        # Normalize defaults
        normalized: List[Dict[str, Any]] = []
        for call in raw_calls:
            full: Dict[str, Any] = {}
            for iname, idef in cdef.inputs.items():
                val = call.get(iname, idef.default)
                if idef.merge == "list" and not isinstance(val, list):
                    val = [val]
                full[iname] = val
            normalized.append(full)

        # Group by all inputs with merge == "unset" (classifiers.md:203)
        unset_keys = sorted(k for k, v in cdef.inputs.items() if v.merge == "unset")
        groups: Dict[Tuple[Any, ...], List[Dict[str, Any]]] = {}
        for item in normalized:
            gkey = tuple(item[k] for k in unset_keys)
            groups.setdefault(gkey, []).append(item)

        merged_runs: List[Dict[str, Any]] = []
        for _, grp in groups.items():
            run_inputs: Dict[str, Any] = {}
            for iname, idef in cdef.inputs.items():
                vals = [g[iname] for g in grp]
                if idef.merge == "unset":
                    run_inputs[iname] = vals[0]
                elif idef.merge == "right":
                    assert idef.values is not None
                    run_inputs[iname] = max(vals, key=lambda v: idef.values.index(v))
                elif idef.merge == "left":
                    assert idef.values is not None
                    run_inputs[iname] = min(vals, key=lambda v: idef.values.index(v))
                elif idef.merge == "max":
                    run_inputs[iname] = max(vals)
                elif idef.merge == "min":
                    run_inputs[iname] = min(vals)
                elif idef.merge == "list":
                    seen: List[str] = []
                    for lst in vals:
                        for x in (lst if isinstance(lst, list) else [lst]):
                            if x not in seen:
                                seen.append(x)
                    run_inputs[iname] = seen
                else:
                    raise PolicyError(f"Unknown merge mode: {idef.merge!r}")
            merged_runs.append(run_inputs)
        return merged_runs


@dataclass
class ClassifierRunTrace:
    answered_all_outputs: bool
    outputs: Dict[str, Any]
    requested_any_diff: bool
    read_complete_diff: bool
    diff_access_denied: bool = False
    exceeded_budget: bool = False


@dataclass
class EnforcedRunOutcome:
    status: str                              # complete | incomplete | error
    outputs: Optional[Dict[str, Any]]
    can_resolve_findings: bool
    can_lower_severity: bool
    can_spawn_subagents: bool
    can_remove_labels_or_reviewers: bool
    warning: Optional[str] = None


def enforce_diff_completeness(trace: ClassifierRunTrace) -> EnforcedRunOutcome:
    """
    Exact All-or-None Diff Completeness Enforcer (classifiers.md:325-336):
    - Budget exceeded or missing output -> incomplete
    - Requested ANY diff & (didn't read all OR denied) -> incomplete (discard answer!)
    - Requested NO diff -> STILL completes (not caught by incomplete/error),
      but cannot resolve findings, lower severity, or spawn sub-agents.
    """
    if trace.exceeded_budget or not trace.answered_all_outputs:
        return EnforcedRunOutcome("incomplete", None, False, False, False, False, "Run incomplete (budget or missing output)")
    if trace.requested_any_diff:
        if trace.diff_access_denied or not trace.read_complete_diff:
            return EnforcedRunOutcome("incomplete", None, False, False, False, False, "Requested diff without reading complete diff -> incomplete")
        return EnforcedRunOutcome("complete", dict(trace.outputs), True, True, True, True)
    # Zero-read diff case (classifiers.md:327)
    return EnforcedRunOutcome(
        status="complete",
        outputs=dict(trace.outputs),
        can_resolve_findings=False,
        can_lower_severity=False,
        can_spawn_subagents=False,
        can_remove_labels_or_reviewers=True,
        warning="Run may not have read the whole diff",
    )


# ============================================================================
# 7. SHIP GUARD CLIENT: DOUBLE-TOCTOU, AUTO-MERGE & MCP COMMIT-CHECKS
#    (gh_pr_manager_slice.js:542-648,912-960 + mcp/commit-checks.ts:1-119)
# ============================================================================

class GitHubTransport:
    """Abstract interface matching Desktop ghRest client for testing & production injection."""

    def fetch_head_oid(self, owner: str, repo: str, pr_number: int) -> str:
        raise NotImplementedError

    def post_review(self, owner: str, repo: str, pr_number: int, payload: Dict[str, Any]) -> Dict[str, Any]:
        raise NotImplementedError

    def dismiss_review(self, owner: str, repo: str, pr_number: int, review_id: int, message: str) -> None:
        raise NotImplementedError

    def graphql_enable_auto_merge(
        self, node_id: str, merge_method: Optional[str], expected_head_oid: Optional[str]
    ) -> Dict[str, Any]:
        raise NotImplementedError


class ShipGuardClient:
    """1:1 reference of GitHubPrManager double-TOCTOU & Auto-Merge + commit-checks.ts."""

    def __init__(self, transport: GitHubTransport) -> None:
        self.transport = transport
        self.cache_invalidations: int = 0

    def invalidate_pr_caches(self) -> None:
        self.cache_invalidations += 1

    def submit_approval_with_double_toctou(
        self,
        owner: str,
        repo: str,
        pr_number: int,
        expected_sha: Optional[str],
        body: str = "",
        event: str = "approve",
    ) -> Dict[str, Any]:
        """Exact mirror of submitPrReview + withdrawApprovalIfHeadMoved (gh_pr_manager_slice.js:542-648)."""
        event_map = {"approve": "APPROVE", "request_changes": "REQUEST_CHANGES", "comment": "COMMENT"}
        if event not in event_map:
            return {"success": False, "error": f'Invalid review event: "{event}"'}
        trimmed = body.strip()
        if event != "approve" and not trimmed:
            return {"success": False, "error": "A review comment is required."}
        if expected_sha is not None and not re.fullmatch(r"[0-9a-fA-F]{40}", expected_sha):
            return {"success": False, "error": "Invalid commit SHA."}

        # Gate 1: Pre-check headRefOid
        if expected_sha is not None:
            try:
                head_before = self.transport.fetch_head_oid(owner, repo, pr_number)
            except Exception as exc:
                return {"success": False, "error": f"Could not read PR head before review; nothing was sent: {exc}"}
            if head_before != expected_sha:
                self.invalidate_pr_caches()
                return {"success": False, "error": "Head moved before review", "head_moved": True}

        # Commit-bound POST
        payload: Dict[str, Any] = {"event": event_map[event]}
        if trimmed:
            payload["body"] = trimmed
        if expected_sha is not None:
            payload["commit_id"] = expected_sha
        resp = self.transport.post_review(owner, repo, pr_number, payload)

        # Gate 2: Post-check & auto-dismiss if approve + expected_sha
        if event == "approve" and expected_sha is not None:
            res = self._withdraw_approval_if_head_moved(owner, repo, pr_number, expected_sha, resp.get("id"))
            self.invalidate_pr_caches()
            if res is not None:
                return res
            return {"success": True}

        self.invalidate_pr_caches()
        return {"success": True}

    def _withdraw_approval_if_head_moved(
        self, owner: str, repo: str, pr_number: int, expected_sha: str, review_id: Any
    ) -> Optional[Dict[str, Any]]:
        # Re-read headRefOid with 1 retry (tried twice, gh_pr_manager_slice.js:613)
        head_after: Optional[str] = None
        last_err: Optional[Exception] = None
        for _ in range(2):
            try:
                head_after = self.transport.fetch_head_oid(owner, repo, pr_number)
                last_err = None
                break
            except Exception as exc:
                last_err = exc
        if last_err is not None:
            return {
                "success": False,
                "error": "Could not re-read PR head after approving (tried twice); approval stands unverified",
                "approval_stands": True,
            }
        if head_after == expected_sha:
            return None

        unwithdrawn = {
            "success": False,
            "error": "Head moved while approving and approval could not be dismissed",
            "head_moved": True,
            "approval_stands": True,
        }
        if not isinstance(review_id, int) or isinstance(review_id, bool):
            return unwithdrawn
        try:
            self.transport.dismiss_review(owner, repo, pr_number, review_id, "PR head moved while approving")
        except Exception:
            return unwithdrawn
        return {
            "success": False,
            "error": "Dismissed approval because PR head moved while posting",
            "head_moved": True,
        }

    def enable_auto_merge(
        self,
        node_id: str,
        expected_head_oid: Optional[str],
        merge_method: Optional[str] = None,
        is_merge_queue_enabled: bool = False,
        default_method_without_squash: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Exact mirror of enableAutoMerge (gh_pr_manager_slice.js:912-960)."""
        if expected_head_oid is not None and not re.fullmatch(r"[0-9a-fA-F]{40}", expected_head_oid):
            return {"success": False, "error": "Invalid commit SHA."}
        effective_method = None if is_merge_queue_enabled else (merge_method or default_method_without_squash or "SQUASH")
        try:
            self.transport.graphql_enable_auto_merge(node_id, effective_method, expected_head_oid)
            self.invalidate_pr_caches()
            return {"success": True, "merge_method_sent": effective_method, "expected_head_oid": expected_head_oid}
        except Exception as exc:
            if expected_head_oid is not None:
                self.invalidate_pr_caches()
            return {"success": False, "error": str(exc)}


def check_commit_paths(
    paths: Sequence[str],
    restored_pathspecs: Sequence[str] = (),
    git_filters: Optional[Dict[str, str]] = None,
    is_delete: bool = False,
    is_dir_fn: Optional[Callable[[str], bool]] = None,
) -> None:
    """
    1:1 mirror of claude-code-action/src/mcp/commit-checks.ts:checkCommitPaths.
    Raises ValueError if any path violates the 3 API-commit guards.
    """
    names = [p.replace("\\", "/") for p in paths]

    def _same_or_inside(p: str, parent: str) -> bool:
        return p == parent or p.startswith(parent + "/")

    def _matches(path: str, spec: str, or_holds: bool) -> bool:
        name = re.sub(r"^:\([^)]*\)", "", spec)
        if name.startswith("**/"):
            return os.path.basename(path) == name[3:]
        return _same_or_inside(path, name) or (or_holds and _same_or_inside(name, path))

    def _refuse(bad: List[str], reason: str) -> None:
        if bad:
            raise ValueError(f"{', '.join(bad)} can't be committed: {reason} Nothing was committed.")

    # Guard 1: .claude-pr review copies
    if not is_delete:
        _refuse(
            [n for n in names if _same_or_inside(n, ".claude-pr")],
            "the action made these copies for reading.",
        )

    # Guard 2: .restored-paths taken from base branch
    _refuse(
        [n for n in names if any(_matches(n, spec, is_delete) for spec in restored_pathspecs)],
        "the action took them from another branch for this run.",
    )

    if is_delete:
        has_glob = any("**/" in spec for spec in restored_pathspecs)
        if has_glob and is_dir_fn is not None:
            _refuse(
                [n for n in names if is_dir_fn(n)],
                "it is a directory, so delete its files by name.",
            )
        return

    # Guard 3: non-LFS git filters (API commits bypass clean filters!)
    if git_filters:
        _refuse(
            [n for n in names if n in git_filters and git_filters[n] != "lfs"],
            "a git filter changes what is stored for them, and commits through the API don't apply it.",
        )


# ============================================================================
# 7.5 CLI v2.1.358 /ship & /steward WATCH-MODE SAFETY GUARDS
#     (ship_steward_full_pool.txt, ship_never_edit.txt, ship_pr_create.txt)
# ============================================================================

WATCH_MAX_TEXT_CHARS = 8000

# Verbatim allowed watch binary basename regex (ship_never_edit.txt:9)
WATCH_ALLOWED_BIN_RE = re.compile(
    r"^(?:gh|git|cat|date|find|grep|head|ls|sleep|tail|wc|git-lfs|gpg|gpgsm|"
    r"less|ssh|sh|bash|pwsh|powershell|git-(?:credential|remote)-.*)(?:\.\w+)?$"
)

# Verbatim companion utilities allowed on a gh/git line (ship_steward_full_pool.txt:693,1553)
WATCH_COMPANION_BINS = frozenset({
    "cat", "grep", "head", "tail", "wc", "ls", "find",
    "echo", "date", "sleep", "test", "true", "false",
})
WATCH_PIPE_ONLY_BINS = frozenset({"cat", "grep", "head", "tail", "wc"})
WATCH_FORBIDDEN_WRAPPERS = frozenset({
    "eval", "exec", "source", ".", "env", "command", "xargs", "timeout",
    "nohup", "sudo", "su", "flock", "script",
})
WATCH_SHELL_BINS = frozenset({"sh", "bash", "zsh", "dash", "ksh", "ash", "pwsh", "powershell", "cmd"})

# Verbatim sensitive env-var regex (ship_steward_full_pool.txt:861)
WATCH_DANGEROUS_ENV_RE = re.compile(
    r"^(?:gh_|git_|github_(?:enterprise_)?token$|path$|ld_(?:preload|library_path|audit)$|dyld_)",
    re.IGNORECASE,
)
# Verbatim safe GIT_* env-var allowlist (ship_steward_full_pool.txt:1954,1982)
WATCH_SAFE_GIT_ENV_RE = re.compile(
    r"^GIT_(?:(?:SEQUENCE_)?EDITOR|PAGER|ASKPASS|TERMINAL_PROMPT|OPTIONAL_LOCKS|"
    r"NO_LAZY_FETCH|INSTALL_ROOT|(?:SSH|SSL_|LFS_|AUTHOR_|COMMITTER_)\w*)$"
)
WATCH_SAFE_GIT_REDIRECT_RE = re.compile(r"^GIT_REDIRECT_STD(?:OUT|ERR)$")
# Explicitly blocked git env vars even though prefix matches SSH/SSL_ (ship_steward_full_pool.txt:1446)
WATCH_EXPLICIT_BLOCKED_GIT_ENVS = frozenset({"GIT_SSH_COMMAND", "GIT_SSL_NO_VERIFY"})

# Verbatim keychain / credential-tool regex (ship_never_edit.txt:9)
WATCH_KEYCHAIN_ACCESS_RE = re.compile(
    r"\bsecret-tool\b|\bsecurity\s+(?:-\S*(?:\s+[^\s-]\S*)*\s+)*(?:-\w*i\b|export\b|find-|dump-|unlock-)|"
    r"find-(?:generic|internet)-password|dump-keychain"
)

# Verbatim multi-forge CI/templates/CODEOWNERS never-edit regex (ship_never_edit.txt:9)
WATCH_NEVER_EDIT_FORGE_CI_RE = re.compile(
    r"^(?:[^.\\/][^\\/]*[\\/])*(?:(?:(?:[\w-]*\.)?gitlab-ci|\.?azure-pipelines[^\\/]*|\.vsts-ci)\.ya?ml|"
    r"bitbucket-pipelines\.yml|jenkinsfile|"
    r"\.(?:gitlab|gitlab-ci(?:\.d)?|azure-pipelines|azuredevops|vsts-ci)(?:[\\/][^.\\/][^\\/]*)+\.(?:md|ya?ml)|"
    r"\.azuredevops[\\/]pull_request_template(?:[\\/][^.\\/][^\\/]*)*\.txt|"
    r"\.(?:gitlab|azuredevops|bitbucket)[\\/]codeowners)$",
    re.IGNORECASE,
)

# Windows 8.3 short-name segment detector (CLAUDE~1 -> .claude, ship_steward_full_pool.txt:1430,1937)
WATCH_WIN83_SHORT_NAME_RE = re.compile(r"^[^.]{1,6}~[^.]{1,2}(?:\.[^.]{1,3})?$")

# Verbatim watch review marker regex (ship_steward_full_pool.txt:1982)
WATCH_REVIEW_MARKER_RE = re.compile(
    r"^<!-- (claude-code-ship-local(?: reviewed=[0-9a-f]{40}(?:[0-9a-f]{24})?)?) -->\n"
)

_WATCH_GIT_WRITE_SUBCMDS = frozenset({
    "add", "commit", "push", "merge", "checkout", "switch", "rebase",
    "reset", "cherry-pick", "revert", "stash", "tag", "branch", "rm", "mv", "clean", "restore",
})
_WATCH_GIT_HISTORY_REWRITE_SUBCMDS = frozenset({"rebase", "reset", "stash", "tag"})
_WATCH_GH_WRITE_SUBCMDS = frozenset({"create", "edit", "comment", "merge", "close", "reopen", "rerun", "review"})
_WATCH_DEFAULT_PATH_PROGRAMS = (
    "gh", "git", "git-lfs", "gpg", "gpgsm", "ssh", "sh", "bash", "pwsh", "powershell",
)
_WATCH_SHELL_SUBST_RE = re.compile(r"`|\$\(|\$\{|\$\[|<\(|>\(")
_WATCH_VAR_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\+?=")
_WATCH_LOOP_KW_RE = re.compile(r"(?:^|[;&|\n])\s*(?:for|while|until|select)\b")
_WATCH_HEREDOC_START_RE = re.compile(r"<<-?\s*'([A-Za-z_][A-Za-z0-9_]*)'")
_WATCH_WIN_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
_WATCH_SHARED_LIB_OR_BIN_RE = re.compile(
    r"(?:\.so(?:\.[0-9A-Za-z._-]+)?|\.dll|\.exe|\.cmd|\.exe\.manifest)$",
    re.IGNORECASE,
)


def _strip_quoted_heredocs(command: str) -> Tuple[str, List[str]]:
    """Strip single-quoted heredoc bodies (<<'WORD'...WORD) while preserving header lines."""
    lines = command.splitlines()
    header_lines: List[str] = []
    bodies: List[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        m = _WATCH_HEREDOC_START_RE.search(line)
        header_lines.append(line)
        i += 1
        if m:
            delim = m.group(1)
            body_lines: List[str] = []
            while i < len(lines) and lines[i] != delim:
                body_lines.append(lines[i])
                i += 1
            if i < len(lines) and lines[i] == delim:
                i += 1
            bodies.append("\n".join(body_lines))
    return "\n".join(header_lines), bodies


def _split_shell_segments(line: str) -> List[Tuple[str, str]]:
    """Split a shell line into (preceding_op, segment_text) respecting single/double quotes."""
    segments: List[Tuple[str, str]] = []
    buf: List[str] = []
    op = ""
    in_sq = False
    in_dq = False
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch == "'" and not in_dq:
            in_sq = not in_sq
            buf.append(ch)
            i += 1
        elif ch == '"' and not in_sq:
            in_dq = not in_dq
            buf.append(ch)
            i += 1
        elif not in_sq and not in_dq:
            if line[i:i + 2] in ("&&", "||"):
                seg = "".join(buf).strip()
                if seg:
                    segments.append((op, seg))
                op = line[i:i + 2]
                buf = []
                i += 2
            elif ch in (";", "|", "\n"):
                seg = "".join(buf).strip()
                if seg:
                    segments.append((op, seg))
                op = ch
                buf = []
                i += 1
            elif ch == "&" and (i == 0 or line[i - 1] not in (">", "<")):
                seg = "".join(buf).strip()
                if seg:
                    segments.append((op, seg))
                segments.append(("&", ""))
                op = "&"
                buf = []
                i += 1
            else:
                buf.append(ch)
                i += 1
        else:
            buf.append(ch)
            i += 1
    seg = "".join(buf).strip()
    if seg:
        segments.append((op, seg))
    return segments


def _has_forbidden_redirection(segment: str) -> Optional[str]:
    """Allow only redirections to /dev/null (and 2>&1 only if checked by caller); reject file writes."""
    in_sq = False
    in_dq = False
    i = 0
    n = len(segment)
    while i < n:
        ch = segment[i]
        if ch == "'" and not in_dq:
            in_sq = not in_sq
            i += 1
            continue
        if ch == '"' and not in_sq:
            in_dq = not in_dq
            i += 1
            continue
        if not in_sq and not in_dq:
            # Skip quoted heredoc header <<'WORD'
            if segment[i:i + 2] == "<<":
                i += 2
                continue
            if ch in (">", "<"):
                rest = segment[i:]
                m_null = re.match(r"^(?:>>|>\|?|&>|>&|<>)\s*/dev/null(?=$|\s)", rest)
                m_fd = re.match(r"^>&\d+(?=$|\s)", rest)
                if m_null:
                    i += m_null.end()
                    continue
                if m_fd:
                    i += m_fd.end()
                    continue
                return rest.split()[0] if rest.split() else ch
        i += 1
    return None


def _check_skill_refused_flags(
    prog: str, tokens: List[str], *, is_powershell: bool = False
) -> Optional[str]:
    """Enforce exact CLI v2.1.358 skill-active refused flag globs (ship_steward_full_pool.txt:125,957,1993)."""
    args = tokens[1:]
    norm = (lambda s: s.lower()) if is_powershell else (lambda s: s)
    if prog == "git":
        for tok in args:
            if norm(tok).startswith("--output"):
                return "Refused flag: git --output* writes to an arbitrary path"
        sub = args[0] if args else ""
        sub_args = args[1:]
        if sub == "checkout":
            for tok in sub_args:
                nt = norm(tok)
                if nt.startswith("-f") or nt.startswith("--f"):
                    return f"Refused flag on git checkout: {tok}"
        elif sub == "add":
            for tok in sub_args:
                nt = norm(tok)
                if nt.startswith("-f") or nt.startswith("--f") or nt.startswith("--c"):
                    return f"Refused flag on git add: {tok}"
        elif sub == "commit":
            for tok in sub_args:
                nt = norm(tok)
                if (
                    nt.startswith("-F") or (is_powershell and nt.startswith("-f"))
                    or nt.startswith("--fil") or nt.startswith("--no-veri")
                    or nt.startswith("--no-g") or nt.startswith("--am")
                    or nt.startswith("--allow-empty") or nt.startswith("--ree")
                    or nt.startswith("--reu") or nt.startswith("--te")
                    or nt.startswith("-t") or nt.startswith("--pathspec-fr")
                ):
                    return f"Refused flag on git commit: {tok}"
        elif sub == "push":
            for tok in sub_args:
                nt = norm(tok)
                stripped = nt.strip("'\"")
                if (
                    nt.startswith("-f") or nt.startswith("--force")
                    or nt.startswith("-d") or nt.startswith("--de")
                    or nt.startswith("--no-veri") or nt.startswith("--pru")
                    or nt.startswith("--rece") or nt.startswith("--e")
                    or nt.startswith("--pu") or nt.startswith("-o")
                    or nt.startswith("--m")
                    or stripped.startswith("+") or stripped.startswith(":")
                ):
                    return f"Refused flag/refspec on git push: {tok}"
    elif prog == "gh" and len(args) >= 2 and args[0] == "pr":
        sub = args[1]
        sub_args = args[2:]
        if sub == "create":
            for tok in sub_args:
                nt = norm(tok)
                if (
                    nt.startswith("-R") or (is_powershell and nt.startswith("-r"))
                    or nt.startswith("--repo")
                    or nt.startswith("-H") or (is_powershell and nt.startswith("-h"))
                    or nt.startswith("--head")
                    or nt.startswith("-F") or (is_powershell and nt.startswith("-f"))
                    or nt.startswith("--body-file")
                    or nt.startswith("--recover")
                ):
                    return f"Refused flag on gh pr create: {tok}"
                if is_powershell and (nt.startswith("--base") or nt.startswith("-b")):
                    return f"Refused flag on PowerShell gh pr create: {tok} (use --body, omit --base)"
        elif sub == "edit":
            for tok in sub_args:
                nt = norm(tok)
                if (
                    nt.startswith("-R") or (is_powershell and nt.startswith("-r"))
                    or nt.startswith("--repo")
                    or nt.startswith("-F") or (is_powershell and nt.startswith("-f"))
                    or nt.startswith("--body-file")
                    or nt.startswith("-B") or (is_powershell and nt.startswith("-b"))
                    or nt.startswith("--base")
                    or nt.startswith("http")
                ):
                    return f"Refused flag/selector on gh pr edit: {tok}"
    return None


def check_watch_shell_hygiene(
    command: str,
    env: Optional[Dict[str, str]] = None,
    *,
    is_powershell: bool = False,
    is_sandbox_on: bool = True,
    enforce_skill_flag_refusals: bool = True,
) -> Tuple[bool, Optional[str]]:
    """Enforce CLI v2.1.358 /ship & /steward Watch-Mode shell hygiene & env-var fence.

    Returns (True, None) if safe, or (False, reason) on refusal.
    Sources: ship_never_edit.txt:2-9, ship_steward_full_pool.txt:125,691-698,861,957,1446,1552-1553,1954,1982,1993,2349-2380.
    """
    if env:
        for k in env:
            if WATCH_DANGEROUS_ENV_RE.match(k):
                ku = k.upper()
                if ku == "PATH":
                    continue  # Validated separately by check_path_symlink_into_checkout
                if ku in WATCH_EXPLICIT_BLOCKED_GIT_ENVS:
                    return False, f"Blocked dangerous git environment variable: {k}"
                if WATCH_SAFE_GIT_ENV_RE.match(k) or WATCH_SAFE_GIT_REDIRECT_RE.match(k):
                    continue
                return False, f"Blocked watch-mode environment variable: {k}"

    if not command or not command.strip():
        return False, "Empty shell command"
    if len(command) > WATCH_MAX_TEXT_CHARS:
        return False, f"Command exceeds {WATCH_MAX_TEXT_CHARS}-character watch limit ({len(command)})"

    header, _bodies = _strip_quoted_heredocs(command)

    # Trailing backslash line continuation (ship_steward_full_pool.txt:694,1553,2414)
    for raw_line in header.splitlines():
        if raw_line.endswith("\\") or re.search(r"\\\s+$", raw_line):
            return False, "Refused trailing backslash line continuation in watch mode"

    # Substitutions / backticks outside quoted heredocs (ship_never_edit.txt:5,9; :2417)
    if _WATCH_SHELL_SUBST_RE.search(header):
        return False, "Refused shell substitution or backtick (` $( ${ $[ <( >() in watch mode"

    # Keychain / credential store probes (ship_never_edit.txt:9, :2380)
    if WATCH_KEYCHAIN_ACCESS_RE.search(header):
        return False, "Refused credential/keychain access command in watch mode"

    # Shell loops around commands (ship_never_edit.txt:5)
    if _WATCH_LOOP_KW_RE.search(header):
        return False, "Refused shell loop in watch mode"

    segments = _split_shell_segments(header)
    if any(op == "&" for op, _ in segments):
        return False, "Refused background execution (&) in watch mode"

    has_gh_or_git = False
    parsed_segments: List[Tuple[str, str, List[str]]] = []
    for op, seg in segments:
        if not seg:
            continue
        try:
            tokens = shlex.split(seg, posix=True)
        except ValueError as exc:
            return False, f"Unparseable shell quoting in watch mode: {exc}"
        if not tokens:
            continue
        # Detect inline variable assignments (FOO=bar cmd)
        if _WATCH_VAR_ASSIGN_RE.match(tokens[0]):
            return False, f"Refused shell variable assignment in watch mode: {tokens[0]}"
        prog = os.path.basename(tokens[0])
        if prog in WATCH_FORBIDDEN_WRAPPERS:
            return False, f"Refused wrapper command in watch mode: {prog}"
        if prog in WATCH_SHELL_BINS and any(t in ("-c", "-lc", "-ic", "-Command") for t in tokens[1:]):
            return False, f"Refused subshell wrapper ({prog} -c) in watch mode"
        if prog == "find" and any(t in ("-exec", "-execdir", "-ok", "-okdir") for t in tokens[1:]):
            return False, "Refused find -exec wrapper in watch mode"
        if prog in ("gh", "git"):
            has_gh_or_git = True
        parsed_segments.append((op, prog, tokens))

    # Redirection check (edit files with file tools, not `cat > file`, ship_never_edit.txt:5)
    for op, seg in segments:
        bad_redir = _has_forbidden_redirection(seg)
        if bad_redir is not None:
            return False, f"Refused file redirection ({bad_redir}) in watch mode; use file tools or /dev/null"

    if not has_gh_or_git:
        return True, None

    write_count = 0
    gh_indices: List[int] = []
    for idx, (op, prog, tokens) in enumerate(parsed_segments):
        if prog in ("gh", "git"):
            if enforce_skill_flag_refusals:
                refusal = _check_skill_refused_flags(prog, tokens, is_powershell=is_powershell)
                if refusal is not None:
                    return False, refusal
            if prog == "git":
                sub = tokens[1] if len(tokens) > 1 else ""
                if sub in _WATCH_GIT_HISTORY_REWRITE_SUBCMDS:
                    return False, f"Refused history-rewriting or forbidden git subcommand in watch mode: git {sub}"
                if sub in _WATCH_GIT_WRITE_SUBCMDS:
                    write_count += 1
            else:
                gh_indices.append(idx)
                sub = tokens[2] if len(tokens) > 2 else (tokens[1] if len(tokens) > 1 else "")
                if (
                    (len(tokens) > 2 and tokens[1] in ("pr", "run") and sub in _WATCH_GH_WRITE_SUBCMDS)
                    or (len(tokens) > 1 and tokens[1] == "api" and any(t in ("-X", "--method", "POST", "PATCH", "PUT", "DELETE") for t in tokens[2:]))
                ):
                    write_count += 1
            # Pipe target restriction for gh/git (ship_steward_full_pool.txt:1552)
            if op == "|":
                return False, f"Refused piping into {prog} in watch mode"
        elif prog == "cd":
            if idx != 0 or op != "":
                return False, "Leading cd only is allowed on a git line"
        elif prog in WATCH_COMPANION_BINS:
            if op == "|" and prog not in WATCH_PIPE_ONLY_BINS:
                return False, f"gh/git may only pipe into {sorted(WATCH_PIPE_ONLY_BINS)}, not {prog}"
        else:
            return False, f"Refused non-allowlisted companion '{prog}' on a gh/git watch line"

    # Write command must stand alone on its line (allow leading `cd` for git only, ship_never_edit.txt:3, :1552)
    if write_count > 1:
        return False, "Refused multiple write gh/git commands on one line; each gets a call of its own"
    if write_count == 1:
        non_cd = [(op, p) for op, p, _ in parsed_segments if p != "cd"]
        if len(non_cd) > 1:
            return False, "A write gh/git command must stand alone on its line (no chained command or sleep)"

    # Sandbox gh rule: `gh` with anything else on its line runs inside sandbox and fails (ship_never_edit.txt:2)
    if is_sandbox_on and gh_indices:
        if parsed_segments[0][1] == "cd":
            return False, "With sandbox on, run cd in a call of its own before gh (not cd && gh)"
        if len(parsed_segments) > 1:
            # Only piping a run's log into cat/grep/head/tail/wc is allowed with gh
            gh_tokens = parsed_segments[gh_indices[0]][2]
            is_log_pipe = (
                len(parsed_segments) == 2
                and gh_indices[0] == 0
                and parsed_segments[1][0] == "|"
                and parsed_segments[1][1] in WATCH_PIPE_ONLY_BINS
                and len(gh_tokens) >= 2
                and gh_tokens[1] == "run"
            )
            if not is_log_pipe:
                return False, "With sandbox on, gh cannot share a line with other commands (except piping a run's log)"

    return True, None


def _is_path_within(candidate: str, root: str) -> bool:
    """Return True if normalized real path `candidate` equals or lies inside `root`."""
    try:
        common = os.path.commonpath([candidate, root])
        return common == root
    except ValueError:
        return False


def check_path_symlink_into_checkout(
    path_env: str,
    checkout_dir: str,
    temp_dir: Optional[str] = None,
    *,
    path_sep: Optional[str] = None,
    watch_programs: Optional[Sequence[str]] = None,
) -> Tuple[bool, Optional[str]]:
    """Verify PATH entries and watch executables do not resolve into checkout or temp dir.

    Enforces CLI v2.1.358 PATH hygiene rules (ship_steward_full_pool.txt:1424-1425,2349):
      - Rejects empty entries (leading/trailing/doubled separator), '.', '..', relative paths,
        '~', unexpanded variables ($VAR / %VAR%), and /proc or /dev paths.
      - Rejects any PATH directory inside checkout_dir or temp_dir.
      - Rejects any gh/git/helper symlink inside a PATH directory whose target resolves into
        checkout_dir (or temp_dir).
    """
    if path_env is None or path_env == "":
        return False, "PATH is empty"
    sep = path_sep if path_sep is not None else os.pathsep
    entries = path_env.split(sep)

    checkout_real = os.path.realpath(checkout_dir)
    temp_real = os.path.realpath(temp_dir) if temp_dir else None
    progs = tuple(watch_programs) if watch_programs is not None else _WATCH_DEFAULT_PATH_PROGRAMS

    for idx, entry in enumerate(entries):
        if entry == "":
            return False, f"PATH entry #{idx + 1} is empty (stray/doubled/trailing '{sep}', stands for current folder)"
        if entry != entry.strip():
            return False, f"PATH entry #{idx + 1} has leading or trailing whitespace: {entry!r}"
        if entry.startswith("~"):
            return False, f"PATH entry #{idx + 1} starts with '~' (path_tilde): {entry}"
        if "$" in entry or "%" in entry:
            return False, f"PATH entry #{idx + 1} contains unexpanded variable (path_variable): {entry}"
        parts = re.split(r"[\\/]+", entry)
        if "." in parts or ".." in parts:
            return False, f"PATH entry #{idx + 1} contains '.' or '..' segment (path_dot): {entry}"
        is_abs = entry.startswith("/") or bool(_WATCH_WIN_DRIVE_RE.match(entry))
        if not is_abs:
            return False, f"PATH entry #{idx + 1} is relative (path_relative): {entry}"
        if entry == "/proc" or entry.startswith("/proc/") or entry == "/dev" or entry.startswith("/dev/"):
            return False, f"PATH entry #{idx + 1} points into /proc or /dev: {entry}"

        entry_real = os.path.realpath(entry)
        if _is_path_within(entry_real, checkout_real):
            return False, f"PATH entry '{entry}' resolves inside checkout '{checkout_real}'"
        if temp_real and _is_path_within(entry_real, temp_real):
            return False, f"PATH entry '{entry}' resolves inside session temp dir '{temp_real}'"

        if os.path.isdir(entry_real):
            candidates: Set[str] = set(progs)
            try:
                for fname in os.listdir(entry_real):
                    if fname.startswith("git-credential-") or fname.startswith("git-remote-"):
                        candidates.add(fname)
            except OSError:
                pass
            for prog in sorted(candidates):
                cand_path = os.path.join(entry_real, prog)
                if os.path.islink(cand_path):
                    target_real = os.path.realpath(cand_path)
                    if _is_path_within(target_real, checkout_real):
                        return (
                            False,
                            f"In PATH folder '{entry}', '{prog}' is a symlink leading into checkout ({target_real})",
                        )
                    if temp_real and _is_path_within(target_real, temp_real):
                        return (
                            False,
                            f"In PATH folder '{entry}', '{prog}' is a symlink leading into temp dir ({target_real})",
                        )

    return True, None


def check_never_edit_path(
    path: str,
    *,
    checkout_dir: Optional[str] = None,
    extra_hook_paths: Optional[Iterable[str]] = None,
) -> Tuple[bool, Optional[str]]:
    """Enforce CLI v2.1.358 /ship & /steward never-edit & safe-staging file guard.

    Returns (True, None) if editable/stageable by the watch, or (False, reason) if refused.
    Sources: ship_never_edit.txt:6,9, ship_steward_full_pool.txt:714,1425,1430,1552,1937,2375.
    """
    if not path or "\x00" in path:
        return False, "Invalid empty or NUL-containing path"
    if any(ch in path for ch in ("'", '"', "$", "`")):
        return False, f"Leave to user: path contains quote, '$', or backtick: {path!r}"

    norm = path.replace("\\", "/")
    if norm.startswith("/") or bool(_WATCH_WIN_DRIVE_RE.match(path)):
        if checkout_dir is not None:
            cand_real = os.path.realpath(path)
            co_real = os.path.realpath(checkout_dir)
            if not _is_path_within(cand_real, co_real):
                return False, f"Path is outside checkout '{checkout_dir}': {path}"
            norm = os.path.relpath(cand_real, co_real).replace("\\", "/")
        else:
            return False, f"Absolute path refused without checkout containment check: {path}"

    while norm.startswith("./"):
        norm = norm[2:]
    segments = [s for s in norm.split("/") if s]
    if not segments:
        return False, f"Empty normalized path: {path!r}"
    if ".." in segments:
        return False, f"Path traversal ('..') refused: {path}"

    # Windows 8.3 short-name check (e.g., CLAUDE~1 -> .claude)
    for seg in segments:
        if WATCH_WIN83_SHORT_NAME_RE.match(seg):
            return False, f"Refused Windows 8.3 short-name segment '{seg}' in path: {path}"

    lower_segments = [s.lower() for s in segments]
    lower_norm = "/".join(lower_segments)
    base = lower_segments[-1]

    # Exact never-edit directories & root config files
    if ".claude" in lower_segments or ".agy-ship" in lower_segments:
        return False, f"Never-edit agent configuration path: {path}"
    if ".github" in lower_segments:
        return False, f"Never-edit .github path: {path}"
    if ".git" in lower_segments:
        return False, f"Never-edit .git internal/hook path: {path}"
    if ".husky" in lower_segments:
        return False, f"Never-edit git hook path (.husky): {path}"
    if base in {
        ".mcp.json", ".agy-ship.yml", ".agy-ship.yaml",
        "claude.md", "claude.local.md", "agents.md",
        "codeowners", ".gitattributes", ".gitmodules",
    }:
        return False, f"Never-edit protected repo/agent control file: {path}"
    if base == ".env" or base.startswith(".env."):
        return False, f"Never-edit secret-bearing .env file: {path}"

    # Multi-forge CI workflows, PR templates & CODEOWNERS (verbatim regex, ship_never_edit.txt:9)
    if WATCH_NEVER_EDIT_FORGE_CI_RE.match(lower_norm):
        return False, f"Never-edit multi-forge CI/CODEOWNERS path: {path}"

    # Shared libraries & binary executables/manifests (ship_steward_full_pool.txt:1425)
    if _WATCH_SHARED_LIB_OR_BIN_RE.search(base):
        return False, f"Never-edit shared library/executable/manifest file: {path}"

    # Extra hook/helper paths declared in session settings (ship_steward_full_pool.txt:1552,2370)
    if extra_hook_paths:
        norm_hooks = {p.replace("\\", "/").lstrip("./").lower() for p in extra_hook_paths}
        if lower_norm in norm_hooks:
            return False, f"Never-edit hook/helper target file: {path}"

    return True, None


# ============================================================================
# 8. COMPREHENSIVE SELF-TEST SUITE (All 11 Policy Laws + Attack Boundaries)
# ============================================================================

class _MockTransport(GitHubTransport):
    def __init__(self, head_sequence: Sequence[str], review_id: Any = 9001, fail_dismiss: bool = False) -> None:
        self.heads = list(head_sequence)
        self.review_id = review_id
        self.fail_dismiss = fail_dismiss
        self.posted_reviews: List[Dict[str, Any]] = []
        self.dismissed_ids: List[int] = []
        self.auto_merge_calls: List[Tuple[str, Optional[str], Optional[str]]] = []

    def fetch_head_oid(self, owner: str, repo: str, pr_number: int) -> str:
        val = self.heads.pop(0)
        if isinstance(val, Exception):
            raise val
        return val

    def post_review(self, owner: str, repo: str, pr_number: int, payload: Dict[str, Any]) -> Dict[str, Any]:
        self.posted_reviews.append(payload)
        return {"id": self.review_id}

    def dismiss_review(self, owner: str, repo: str, pr_number: int, review_id: int, message: str) -> None:
        if self.fail_dismiss:
            raise RuntimeError("HTTP 422 dismiss refused")
        self.dismissed_ids.append(review_id)

    def graphql_enable_auto_merge(
        self, node_id: str, merge_method: Optional[str], expected_head_oid: Optional[str]
    ) -> Dict[str, Any]:
        self.auto_merge_calls.append((node_id, merge_method, expected_head_oid))
        return {"clientMutationId": "ok"}


def _assert_raises(exc_type: type, fn: Callable[[], Any], label: str) -> None:
    try:
        fn()
    except exc_type:
        return
    raise AssertionError(f"Expected {exc_type.__name__} for: {label}")


def run_self_tests() -> None:
    sha_a = "a" * 40
    sha_b = "b" * 40

    # --- Test 1: Strict loader rejections (version, unknown key, dup key, nested .claude, blocks+seats, max_age 83d, limits) ---
    loader = PolicyLoader()
    _assert_raises(PolicyError, lambda: loader.load({"version": "1", "rules": []}), "string version '1'")
    _assert_raises(PolicyError, lambda: loader.load({"version": True, "rules": []}), "bool version True")
    _assert_raises(PolicyError, lambda: loader.load({"version": 1, "rules": [], "bogus": 1}), "unknown file key")
    _assert_raises(PolicyError, lambda: loader.load('{"version": 1, "version": 1, "rules": []}'), "duplicate JSON key")
    _assert_raises(PolicyError, lambda: loader.load({"version": 1, "rules": []}, ".claude/skills/x/.claude/approvals.yml"), "nested .claude folder")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "verdict": {"claude": "blocks", "seats": 1}}]
    }), "blocks with seats")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "verdict": {"claude": "comments", "seats": 1, "max_age": "84d"}}]
    }), "max_age > 83d")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "verdict": {"claude": "comments", "seats": 1, "max_age": "30s"}}]
    }), "max_age < 1m")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "if": "pr/authors = bots", "verdict": {"claude": "comments", "seats": 1}}]
    }), "bare pr/authors without ANY/ALL")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "if": "pr/files_changed > 1 AND pr/diff_lines > 2 OR pr/base = 'main'", "verdict": {"claude": "comments", "seats": 1}}]
    }), "mixed AND/OR without parens")
    _assert_raises(PolicyError, lambda: loader.load({
        "version": 1, "rules": [{"purpose": "x", "paths": ["**"], "verdict": {"claude": "comments", "seats": 1}, "override": [{"if": "claude/code_review = pass", "verdict": {"seats": 1}}] * 17}]
    }), ">16 overrides/rule")
    print("[PASS] Test 1: Strict schema, duplicate-key, nested-.claude, max_age [1m..83d], expression & hard-limit validation")

    # --- Test 2: Laws 1-4 (Strictest wins, first true override, NO_RESULT fail-closed fallback, author seat) ---
    starter = loader.load({
        "version": 1,
        "rules": [
            {
                "purpose": "Starter broad rule",
                "paths": ["**"],
                "verdict": {"claude": "comments", "seats": 2},
                "override": [
                    {"if": "claude/code_review = pass", "verdict": {"claude": "approves", "seats": 1}},
                    {"if": "pr/diff_lines <= 10", "verdict": {"claude": "approves", "seats": 0}},
                ],
            },
            {
                "purpose": "Protect .claude",
                "paths": ["**/.claude/**"],
                "nested": "inherit",
                "verdict": {"claude": "comments", "seats": 2},
            },
        ],
    })
    # 2a. NO_RESULT on CR stops BEFORE the diff_lines <= 10 override -> falls back to rule verdict (seats: 2)!
    pr_no_cr = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="alice",
        latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice", "bob"},
        changed_files=[ChangedFile("src/a.py", diff_lines=3)],
        classifier_outcomes={"claude/code_review": ClassifierOutcome(status="error")},
    )
    res_no_cr = evaluate_pr(pr_no_cr, [starter])
    assert res_no_cr.conclusion == "RED" and not res_no_cr.claude_will_approve, f"Expected fail-closed RED, got {res_no_cr}"

    # 2b. CR = pass -> override 1 wins -> seats: 1 filled by author alice + Claude approves!
    pr_pass = copy.deepcopy(pr_no_cr)
    pr_pass.classifier_outcomes["claude/code_review"] = ClassifierOutcome(status="complete", default_output="pass", completed_at=999_900.0)
    res_pass = evaluate_pr(pr_pass, [starter])
    assert res_pass.conclusion == "GREEN" and res_pass.claude_will_approve, f"Expected GREEN+approves, got {res_pass}"

    # 2c. Protected file (.claude/approvals.yml) with CR=pass: strictest rule wins (comments, seats: 2) -> RED waiting for bob
    pr_prot = copy.deepcopy(pr_pass)
    pr_prot.changed_files = [ChangedFile(".claude/approvals.yml", diff_lines=2)]
    res_prot = evaluate_pr(pr_prot, [starter])
    assert res_prot.conclusion == "RED" and res_prot.claude_action == "comments", f"Protected file bypass! {res_prot}"
    print("[PASS] Test 2: Laws 1-4 (NO_RESULT fail-closed fallback, override short-circuit, author seat, protected-file block)")

    # --- Test 3: Laws 5, 7, 9, 10 (Nearest enforcing policy, nested: inherit & bypass, observe, protected-file no-bot) ---
    root_pf = loader.load({
        "version": 1,
        "locals": {"leads": ["alice"]},
        "rules": [
            {"purpose": "Root default", "paths": ["**"], "verdict": {"claude": "comments", "seats": 2}},
            {"purpose": "Root inherit on secrets", "paths": ["**/secrets/**"], "nested": "inherit", "verdict": {"claude": "comments", "seats": 2}},
        ],
    })
    child_loader = PolicyLoader([root_pf.locals_map])
    child_pf = child_loader.load({
        "version": 1,
        "locals": {"leads": ["@^leads", "bob"]},
        "rules": [
            {"purpose": "Child looser", "paths": ["**"], "verdict": {"claude": "approves", "seats": 1}},
        ],
    }, policy_path="pay/.claude/approvals.yml")
    assert child_pf.locals_map["leads"] == ["@^leads", "bob"]

    # Normal file in pay/ uses child's looser rule (nearest decides)
    pr_child = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="alice",
        latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice", "bob"},
        changed_files=[ChangedFile("pay/index.ts", diff_lines=5)],
    )
    assert evaluate_pr(pr_child, [root_pf, child_pf]).conclusion == "GREEN"

    # File in pay/secrets/ hits root's nested: inherit -> still needs 2 seats -> RED
    pr_child_sec = copy.deepcopy(pr_child)
    pr_child_sec.changed_files = [ChangedFile("pay/secrets/key.ts", diff_lines=5)]
    assert evaluate_pr(pr_child_sec, [root_pf, child_pf]).conclusion == "RED"

    # Bot modifying protected file (.gitattributes) under seats: 0 -> protected file enforces 1 human (no bot) & downgrades approves->comments
    bot_pf = loader.load({
        "version": 1,
        "rules": [{"purpose": "Bot pass", "paths": ["**"], "verdict": {"claude": "approves", "seats": 0}}],
    })
    pr_bot_prot = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="dependabot", opener_is_bot=True,
        latest_commit_author="dependabot", latest_commit_pusher="dependabot",
        all_authors={"dependabot"}, write_access_users={"alice"}, write_access_bots={"dependabot"},
        changed_files=[ChangedFile(".gitattributes", diff_lines=1)],
    )
    res_bot_prot = evaluate_pr(pr_bot_prot, [bot_pf])
    assert res_bot_prot.conclusion == "RED" and res_bot_prot.claude_action == "comments", f"Bot bypassed protected file! {res_bot_prot}"
    print("[PASS] Test 3: Nearest policy, @^local, nested: inherit, protected-file no-bot + approves->comments downgrade")

    # --- Test 4: Thread Resolve decision matrix (Edited First Comment trap, Opening Bot rule, Multi-Rule Intersection) ---
    res_pf = loader.load({
        "version": 1,
        "rules": [
            {
                "purpose": "Code files allow humans (not authors) to resolve CR",
                "paths": ["src/**"],
                "verdict": {"claude": "comments", "seats": 2},
                "findings": {"resolution": {"claude/code_review": ["humans", "!pr/authors"]}},
                "override": [{"if": "claude/code_review = pass", "verdict": {"claude": "approves", "seats": 1}}],
            },
            {
                "purpose": "Sensitive auth guard: nobody may resolve",
                "paths": ["src/auth/**"],
                "findings": {"resolution": "nobody"},
            },
        ],
    })
    # 4a. Edited first comment trap: even allowed reviewer resolving CANNOT clear failed review
    pr_edited = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="alice",
        latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice", "bob"},
        changed_files=[ChangedFile("src/app.py", diff_lines=5)],
        classifier_outcomes={"claude/code_review": ClassifierOutcome(status="complete", default_output="fail", completed_at=999_900.0)},
        threads=[FindingThread(
            finding_id="f-11111111", classifier="claude/code_review", severity="high",
            file_path="src/app.py", is_resolved=True, resolved_by="bob",
            first_comment_edited_or_deleted=True,
        )],
    )
    res_edited = evaluate_pr(pr_edited, [res_pf])
    assert res_edited.conclusion == "RED", f"Edited first comment should NOT clear failed review: {res_edited}"

    # 4b. Normal resolve by non-author bob turns failed CR -> pass immediately!
    pr_ok_res = copy.deepcopy(pr_edited)
    pr_ok_res.threads[0].first_comment_edited_or_deleted = False
    res_ok = evaluate_pr(pr_ok_res, [res_pf])
    assert res_ok.conclusion == "GREEN" and any("blocking findings resolved per policy" in n for n in res_ok.notes)

    # 4c. Multi-rule cross-file intersection: touching src/auth/x.py (resolution: nobody) keeps failed CR standing even if finding is in src/app.py!
    pr_cross = copy.deepcopy(pr_ok_res)
    pr_cross.changed_files.append(ChangedFile("src/auth/x.py", diff_lines=2))
    res_cross = evaluate_pr(pr_cross, [res_pf])
    assert res_cross.conclusion == "RED" and any("failed review still stands" in n for n in res_cross.notes)

    # 4d. Opening bot push rule: bot resolve ignored when human pushed latest commit
    bot_res_pf = loader.load({
        "version": 1,
        "rules": [{
            "purpose": "Allow bots to resolve",
            "paths": ["src/**"],
            "verdict": {"claude": "comments", "seats": 2},
            "findings": {"resolution": {"claude/code_review": ["everyone", "!bot:claude"]}},
            "override": [{"if": "claude/code_review = pass", "verdict": {"claude": "comments", "seats": 1}}],
        }],
    })
    pr_bot_res = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_b, opener="renovate", opener_is_bot=True,
        latest_commit_is_first_commit=False, latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"renovate", "alice"}, write_access_users={"alice"}, write_access_bots={"renovate"},
        changed_files=[ChangedFile("src/a.py", diff_lines=3)],
        classifier_outcomes={"claude/code_review": ClassifierOutcome(status="complete", default_output="fail", completed_at=999_900.0)},
        threads=[FindingThread(
            finding_id="f-22222222", classifier="claude/code_review", severity="high",
            file_path="src/a.py", is_resolved=True, resolved_by="renovate", resolved_by_bot=True,
        )],
    )
    res_bot_r = evaluate_pr(pr_bot_res, [bot_res_pf])
    assert res_bot_r.conclusion == "RED" and "f-22222222" in res_bot_r.threads_to_reopen
    print("[PASS] Test 4: Thread Resolve matrix (edited-first-comment trap, policy pass flip, cross-file nobody lock, opening-bot push rule)")

    # --- Test 5: Law 11 reuse + claude/diff + CI file refusal + Fork @claude approve 10s rule + 83d cap ---
    reuse_pf = loader.load({
        "version": 1,
        "rules": [{
            "purpose": "Reuse seats on same_intent",
            "paths": ["**"],
            "verdict": {"claude": "comments", "seats": 2},
            "reuse": {"seats": "claude/diff <= same_intent"},
        }],
    })
    pr_reuse = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_b, opener="alice",
        latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice", "bob"},
        changed_files=[ChangedFile("src/a.py", diff_lines=4)],
        files_changed_since_last_push={"src/a.py"},
        diff_rating_by_approval_sha={sha_a: "same_intent"},
        reviews=[ReviewRecord(reviewer="bob", state="APPROVED", commit_sha=sha_a, submitted_at=999_100.0, approved_diff_files={"src/a.py"})],
    )
    assert evaluate_pr(pr_reuse, [reuse_pf]).conclusion == "GREEN"
    # Adding new CI workflow file makes claude/diff refuse rating -> approval drops -> RED!
    pr_reuse_ci = copy.deepcopy(pr_reuse)
    pr_reuse_ci.push_has_new_ci_or_build_file = True
    assert evaluate_pr(pr_reuse_ci, [reuse_pf]).conclusion == "RED"

    # Fork @claude approve <10s after push rejected, >=10s accepted
    pr_fork = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="outsider", is_fork=True,
        latest_commit_author="outsider", latest_commit_pusher="outsider",
        all_authors={"outsider"}, write_access_users={"bob"},
        changed_files=[ChangedFile("src/a.py", diff_lines=4)],
        reviews=[ReviewRecord(
            reviewer="bob", state="APPROVED", commit_sha=sha_a,
            submitted_at=1005.0, push_timestamp=1000.0, via_comment_approve=True, comment_had_full_sha=True
        )],
    )
    one_seat_pf = loader.load({"version": 1, "rules": [{"purpose": "1 human", "paths": ["**"], "verdict": {"claude": "comments", "seats": 1}}]})
    assert evaluate_pr(pr_fork, [one_seat_pf]).conclusion == "RED"
    pr_fork.reviews[0].submitted_at = 1015.0
    assert evaluate_pr(pr_fork, [one_seat_pf]).conclusion == "GREEN"

    # 83-day hard cap -> Review expired
    pr_old = copy.deepcopy(pr_pass)
    pr_old.first_evaluated_at = pr_old.now - (84 * 86400)
    res_old = evaluate_pr(pr_old, [starter])
    assert res_old.conclusion == "RED" and res_old.title == "Review expired"
    print("[PASS] Test 5: Reuse + CI file refusal, Fork @claude approve 10s gate, and 83d hard cap")

    # --- Test 6: ClassifierCallMerger (right/left/list/max/min/unset) + Diff-completeness enforcer ---
    cdef = ClassifierDef(
        name="repo/scan",
        inputs={
            "rigor": InputDef("rigor", default="quick", merge="right", values=["quick", "standard", "thorough"]),
            "scope": InputDef("scope", default=["core"], merge="list", values=["core", "sec", "billing"]),
            "depth": InputDef("depth", default=1, merge="max", min_val=1, max_val=5),
            "shard": InputDef("shard", default="a", merge="unset", values=["a", "b"]),
        },
    )
    merger = ClassifierCallMerger()
    runs = merger.merge_calls(cdef, [
        {"rigor": "quick", "scope": ["core"], "depth": 2, "shard": "a"},
        {"rigor": "thorough", "scope": ["sec"], "depth": 4, "shard": "a"},
        {"rigor": "standard", "scope": ["billing"], "depth": 3, "shard": "b"},
    ])
    assert len(runs) == 2
    run_a = [r for r in runs if r["shard"] == "a"][0]
    assert run_a["rigor"] == "thorough" and run_a["depth"] == 4 and run_a["scope"] == ["core", "sec"]

    # Partial diff read -> incomplete; zero diff read -> complete with restricted capabilities
    inc = enforce_diff_completeness(ClassifierRunTrace(True, {"risk": "low"}, requested_any_diff=True, read_complete_diff=False))
    assert inc.status == "incomplete" and inc.outputs is None
    zrd = enforce_diff_completeness(ClassifierRunTrace(True, {"risk": "low"}, requested_any_diff=False, read_complete_diff=False))
    assert zrd.status == "complete" and not zrd.can_resolve_findings and zrd.can_remove_labels_or_reviewers
    print("[PASS] Test 6: ClassifierCallMerger (right/list/max/unset) & All-or-None Diff-Completeness Enforcer")

    # --- Test 7: ShipGuardClient Double-TOCTOU (pre-check, mid-flight race auto-dismiss, retry-twice unverified) & Auto-Merge ---
    # 7a. Pre-check catches head move -> nothing posted
    t1 = _MockTransport([sha_b])
    c1 = ShipGuardClient(t1)
    r1 = c1.submit_approval_with_double_toctou("acme", "app", 42, sha_a)
    assert not r1["success"] and r1.get("head_moved") and len(t1.posted_reviews) == 0

    # 7b. Mid-flight push during POST -> post-check detects sha_b and auto-dismisses review 9001!
    t2 = _MockTransport([sha_a, sha_b], review_id=9001)
    c2 = ShipGuardClient(t2)
    r2 = c2.submit_approval_with_double_toctou("acme", "app", 42, sha_a)
    assert not r2["success"] and r2.get("head_moved") and not r2.get("approval_stands") and t2.dismissed_ids == [9001]

    # 7c. Post-check fails twice -> explicit approval_stands=True alert
    t3 = _MockTransport([sha_a, RuntimeError("net1"), RuntimeError("net2")], review_id=9002)
    c3 = ShipGuardClient(t3)
    r3 = c3.submit_approval_with_double_toctou("acme", "app", 42, sha_a)
    assert not r3["success"] and r3.get("approval_stands")

    # 7d. Auto-merge omits mergeMethod when Merge Queue is enabled
    t4 = _MockTransport([])
    c4 = ShipGuardClient(t4)
    r4 = c4.enable_auto_merge("PR_node_1", sha_a, merge_method="SQUASH", is_merge_queue_enabled=True)
    assert r4["success"] and t4.auto_merge_calls == [("PR_node_1", None, sha_a)]
    print("[PASS] Test 7: ShipGuardClient Double-TOCTOU (pre-check, post-check auto-dismiss, retry-twice alert, merge-queue auto-merge)")

    # --- Test 8: MCP check_commit_paths (3 API commit guards) ---
    _assert_raises(ValueError, lambda: check_commit_paths([".claude-pr/CLAUDE.md"]), "commit .claude-pr copy")
    _assert_raises(ValueError, lambda: check_commit_paths(["apps/web/package.json"], restored_pathspecs=[":(top,glob)**/package.json"]), "commit restored package.json")
    _assert_raises(ValueError, lambda: check_commit_paths(["apps/web"], restored_pathspecs=[":(top,glob)**/package.json"], is_delete=True, is_dir_fn=lambda p: p == "apps/web"), "delete dir containing glob-restored file")
    _assert_raises(ValueError, lambda: check_commit_paths(["secrets/prod.env"], git_filters={"secrets/prod.env": "git-crypt"}), "commit non-LFS filtered file")
    # LFS filter is allowed!
    check_commit_paths(["assets/model.bin"], git_filters={"assets/model.bin": "lfs"})
    print("[PASS] Test 8: MCP check_commit_paths (.claude-pr, .restored-paths + dir-delete, non-LFS git filter vs LFS)")

    # --- Test 9: Laws 5/7/9 + org: + nested: bypass + settings/repo_visibility + cross-PR fail propagation ---
    org_pf = loader.load({
        "version": 1,
        "rules": [
            {
                "purpose": "Org minimum on public repos",
                "paths": ["org:**", "!org:sandbox/**"],
                "if": "settings/repo_visibility = public",
                "nested": "inherit",
                "verdict": {"claude": "comments", "seats": [{"count": 1, "from": ["humans", "!pr/authors"]}]},
            },
            {
                "purpose": "Org bypass for generated changelog",
                "paths": ["org:*/CHANGELOG.generated.md"],
                "nested": "bypass",
                "verdict": {"claude": "comments", "seats": 1},
            },
        ],
    }, policy_path=".claude/approvals.yml", is_org_policy=True)
    strict_repo_pf = loader.load({
        "version": 1,
        "rules": [
            {"purpose": "Repo strict 3 seats", "paths": ["**"], "verdict": {"claude": "comments", "seats": 3}},
        ],
    })
    # Private repo hitting org nested: bypass skips repo's strict 3-seat rule -> 1 seat (author) passes!
    pr_bypass = PullRequestContext(
        repo_name="web", base_branch="main", head_sha=sha_a, opener="alice",
        repo_visibility="private", latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice", "bob"},
        changed_files=[ChangedFile("CHANGELOG.generated.md", diff_lines=10)],
    )
    assert evaluate_pr(pr_bypass, [org_pf, strict_repo_pf]).conclusion == "GREEN"
    # Public repo hitting same bypass STILL enforces org's nested: inherit (!pr/authors) -> RED!
    pr_bypass_pub = copy.deepcopy(pr_bypass)
    pr_bypass_pub.repo_visibility = "public"
    assert evaluate_pr(pr_bypass_pub, [org_pf, strict_repo_pf]).conclusion == "RED"

    # Law 5: All rules matched with if=false -> RED "No rule applies"; uncovered -> NEUTRAL
    cond_only_pf = loader.load({
        "version": 1,
        "rules": [{"purpose": "Only release", "paths": ["src/**"], "if": "pr/base = 'release/**'", "verdict": {"claude": "comments", "seats": 1}}],
    })
    pr_no_rule = PullRequestContext(
        repo_name="app", base_branch="main", head_sha=sha_a, opener="alice",
        latest_commit_author="alice", latest_commit_pusher="alice",
        all_authors={"alice"}, write_access_users={"alice"},
        changed_files=[ChangedFile("src/x.py", diff_lines=1)],
    )
    assert evaluate_pr(pr_no_rule, [cond_only_pf]).conclusion == "RED"
    pr_uncov = copy.deepcopy(pr_no_rule)
    pr_uncov.changed_files = [ChangedFile("docs/readme.md", diff_lines=1)]
    assert evaluate_pr(pr_uncov, [cond_only_pf]).conclusion == "NEUTRAL"

    # Law 7: mode: observe file -> NEUTRAL
    obs_pf = loader.load({
        "version": 1, "mode": "observe",
        "rules": [{"purpose": "Observe only", "paths": ["**"], "verdict": {"claude": "blocks"}}],
    })
    assert evaluate_pr(pr_no_rule, [obs_pf]).conclusion == "NEUTRAL"

    # Cross-PR fail propagation on same commit blocks even if local CR has error & fallback override exists
    fallback_pf = loader.load({
        "version": 1,
        "rules": [{
            "purpose": "Block on fail, fallback on error",
            "paths": ["**"],
            "verdict": {"claude": "blocks"},
            "override": [
                {"if": "claude/code_review = error", "verdict": {"claude": "comments", "seats": 1}},
                {"if": "claude/code_review = pass", "verdict": {"claude": "approves", "seats": 1}},
            ],
        }],
    })
    pr_xfail = copy.deepcopy(pr_no_rule)
    pr_xfail.classifier_outcomes["claude/code_review"] = ClassifierOutcome(status="error")
    assert evaluate_pr(pr_xfail, [fallback_pf]).conclusion == "GREEN"
    pr_xfail.cross_pr_cr_failed_same_commit = True
    assert evaluate_pr(pr_xfail, [fallback_pf]).conclusion == "RED"
    print("[PASS] Test 9: Laws 5/7/9 (org: + nested: bypass vs inherit + repo_visibility + No-Rule-Applies + observe + cross-PR fail)")

    # --- Test 10: CLI v2.1.358 /ship & /steward Watch-Mode Safety Guards ---
    # 10a. check_watch_shell_hygiene
    assert check_watch_shell_hygiene("git status") == (True, None)
    assert check_watch_shell_hygiene("cd '/repo' && git diff main...HEAD") == (True, None)
    assert check_watch_shell_hygiene("gh pr view --json number") == (True, None)
    assert check_watch_shell_hygiene("gh run view 42 --log | tail -n 50") == (True, None)
    assert check_watch_shell_hygiene("git add 'src/app.py'") == (True, None)
    assert check_watch_shell_hygiene("gh pr edit --title \"Fix parser\" --body \"Inline body\"") == (True, None)
    assert check_watch_shell_hygiene("git status", env={"GIT_OPTIONAL_LOCKS": "0", "GIT_AUTHOR_NAME": "dev"}) == (True, None)
    # Reject substitutions, backticks, trailing backslash, wrappers, redirects, backgrounding, loops
    assert not check_watch_shell_hygiene("git commit -m \"$(cat msg.txt)\"")[0]
    assert not check_watch_shell_hygiene("git status `id`")[0]
    assert not check_watch_shell_hygiene("git status \\\n")[0]
    assert not check_watch_shell_hygiene("env git push origin HEAD")[0]
    assert not check_watch_shell_hygiene("xargs git add")[0]
    assert not check_watch_shell_hygiene("bash -c 'git push origin HEAD'")[0]
    assert not check_watch_shell_hygiene("git diff > /tmp/out.patch")[0]
    assert not check_watch_shell_hygiene("git status &")[0]
    assert not check_watch_shell_hygiene("for f in a b; do git add $f; done")[0]
    assert not check_watch_shell_hygiene("git add 'a.py' && git commit -m 'x'")[0]
    assert not check_watch_shell_hygiene("cd '/repo' && gh pr view", is_sandbox_on=True)[0]
    assert not check_watch_shell_hygiene("git status && pytest")[0]
    assert not check_watch_shell_hygiene("security find-generic-password -s gh")[0]
    assert not check_watch_shell_hygiene("git commit -m '" + ("a" * 8001) + "'")[0]
    # Reject skill-active refused flags
    assert not check_watch_shell_hygiene("gh pr create --title t --body-file /tmp/b.md")[0]
    assert not check_watch_shell_hygiene("gh pr create --repo o/r --title t --body b")[0]
    assert not check_watch_shell_hygiene("gh pr create --title t -b body", is_powershell=True)[0]
    assert not check_watch_shell_hygiene("gh pr edit https://github.com/o/r/pull/1 --title t --body b")[0]
    assert not check_watch_shell_hygiene("git push --force origin feat")[0]
    assert not check_watch_shell_hygiene("git push origin +feat")[0]
    assert not check_watch_shell_hygiene("git push origin :feat")[0]
    assert not check_watch_shell_hygiene("git add -f .env")[0]
    assert not check_watch_shell_hygiene("git add --chmod=+x script.sh")[0]
    assert not check_watch_shell_hygiene("git commit --no-verify -m 'skip'")[0]
    assert not check_watch_shell_hygiene("git checkout -f main")[0]
    assert not check_watch_shell_hygiene("git log --output=/tmp/x")[0]
    assert not check_watch_shell_hygiene("git rebase origin/main")[0]
    # Reject dangerous env vars (GH_CONFIG_DIR, GIT_DIR, LD_PRELOAD, DYLD_*, GIT_SSL_NO_VERIFY)
    assert not check_watch_shell_hygiene("git status", env={"GH_CONFIG_DIR": "/tmp/gh"})[0]
    assert not check_watch_shell_hygiene("git status", env={"GIT_DIR": "/tmp/.git"})[0]
    assert not check_watch_shell_hygiene("git status", env={"LD_PRELOAD": "/tmp/evil.so"})[0]
    assert not check_watch_shell_hygiene("git status", env={"DYLD_INSERT_LIBRARIES": "/tmp/evil.dylib"})[0]
    assert not check_watch_shell_hygiene("git status", env={"GIT_SSL_NO_VERIFY": "1"})[0]
    assert not check_watch_shell_hygiene("git status", env={"GIT_SSH_COMMAND": "ssh -o StrictHostKeyChecking=no"})[0]

    # 10b. check_path_symlink_into_checkout (including real temp-dir symlink attack!)
    with tempfile.TemporaryDirectory() as td:
        co_dir = os.path.join(td, "repo")
        sess_tmp = os.path.join(td, "session_tmp")
        safe_bin = os.path.join(td, "safe_bin")
        evil_bin = os.path.join(td, "evil_bin")
        os.makedirs(co_dir)
        os.makedirs(sess_tmp)
        os.makedirs(safe_bin)
        os.makedirs(evil_bin)
        # Clean PATH outside checkout & temp
        assert check_path_symlink_into_checkout(safe_bin, co_dir, sess_tmp, path_sep=":") == (True, None)
        # Stray colon / dot / relative / tilde / var / /proc / inside checkout / inside temp
        assert not check_path_symlink_into_checkout(f"{safe_bin}:", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f".:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"bin:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"~/bin:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"$HOME/bin:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"/proc/self/root/bin:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"{co_dir}:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        assert not check_path_symlink_into_checkout(f"{sess_tmp}:{safe_bin}", co_dir, sess_tmp, path_sep=":")[0]
        # Symlinked `gh` inside PATH directory pointing into checkout!
        evil_target = os.path.join(co_dir, "fake_gh")
        with open(evil_target, "w", encoding="utf-8") as f:
            f.write("#!/bin/sh\n")
        os.symlink(evil_target, os.path.join(evil_bin, "gh"))
        ok_sym, msg_sym = check_path_symlink_into_checkout(evil_bin, co_dir, sess_tmp, path_sep=":")
        assert not ok_sym and "symlink leading into checkout" in (msg_sym or "")

    # 10c. check_never_edit_path
    assert check_never_edit_path("src/app.py") == (True, None)
    assert check_never_edit_path("src/file[1].py") == (True, None)  # brackets ok with :(literal)
    for blocked in (
        ".claude/settings.json",
        ".claude/skills/foo/SKILL.md",
        ".mcp.json",
        ".github/workflows/ci.yml",
        "CODEOWNERS",
        "CLAUDE.md",
        "AGENTS.md",
        ".gitattributes",
        ".gitmodules",
        ".git/hooks/pre-commit",
        ".husky/pre-push",
        ".env",
        ".env.production",
        ".gitlab-ci.yml",
        "azure-pipelines.yml",
        "bitbucket-pipelines.yml",
        "Jenkinsfile",
        ".gitlab/CODEOWNERS",
        "CLAUDE~1/settings.json",
        "native/libfoo.so.1",
        "bin/tool.dll",
        "bin/helper.exe",
        "scripts/run.cmd",
        "bin/app.exe.manifest",
        "src/bad'name.py",
        "src/bad$name.py",
        "src/bad`name.py",
        "../escape.py",
    ):
        assert not check_never_edit_path(blocked)[0], f"Expected never-edit refusal for {blocked}"
    assert not check_never_edit_path("scripts/my_hook.sh", extra_hook_paths=["scripts/my_hook.sh"])[0]
    print("[PASS] Test 10: CLI v2.1.358 /ship & /steward watch guards (shell hygiene, env vars, PATH symlink, never-edit)")

    print("\nALL 10 TRACK-C TEST SUITES PASSED (EXIT 0)")


if __name__ == "__main__":
    run_self_tests()
