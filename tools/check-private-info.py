#!/usr/bin/env python3
"""Keep personal and work information out of this public repository.

  python3 tools/check-private-info.py                # working tree: tracked files and new, unignored ones
  python3 tools/check-private-info.py --commit HEAD  # one commit: identity, message, files it touched
  python3 tools/check-private-info.py --range A..B   # every commit in A..B (CI uses this)
  python3 tools/check-private-info.py --pre-push origin
                                      # the refs git passes to a pre-push hook on stdin, and the remote

What it looks for:
  * words listed in a private file that is never committed:
    $PRIVATE_TERMS_FILE if set, otherwise .git/info/private-terms.
    One entry per line, matched case-insensitively. '#' starts a comment.
    An entry that starts with 're:' is a regular expression (case-sensitive unless it uses (?i)).
  * this machine's user name and host name;
  * email addresses, except noreply and example addresses;
  * home-directory paths, private IP addresses, access tokens and private keys;
  * files that record local folder names or secrets, such as .DS_Store and .env;
  * commit authors and committers whose email is not a noreply address.

A line that contains "privacy-check: allow" is skipped.
Matches are masked in the output; pass --show to print them in full.
Exit status: 0 clean, 1 something found, 2 the check itself could not run.
"""
import argparse
import getpass
import os
import re
import socket
import subprocess
import sys

ALLOW_MARK = "privacy-check: allow"
BLOCKED_FILES = re.compile(
    r"(?:^|/)(?:\.DS_Store|Thumbs\.db|desktop\.ini|\.env|\.env\.(?!example$)[^/]+"
    r"|id_rsa|id_ecdsa|id_ed25519|[^/]+\.pem|[^/]+\.p12)$")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
GENERIC = [
    ("home directory path",
     re.compile(r"/Users/(?!Shared\b)[A-Za-z0-9._-]+|/home/(?!runner\b)[a-z0-9._-]+|\b[A-Za-z]:\\Users\\[^\\\s]+")),
    ("private IP address",
     re.compile(r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}"
                r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")),
    ("access token",
     re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}"
                r"|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})")),
    ("private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
]
# Patterns that are safe to run on binary files (images, video): long, specific strings only.
BINARY_SAFE = {"home directory path", "private key"}
IMAGE_SUFFIXES = ("png", "jpg", "jpeg", "gif", "svg", "webp")
GENERIC_USERS = {"root", "runner", "user", "admin", "ubuntu", "debian", "vagrant", "docker"}
GENERIC_HOST = re.compile(r"(?i)(?:localhost|mac|imac|macbook(?:-?(?:pro|air))?|mac-?mini|mac-?studio|ubuntu|debian)(?:-\d+)?")


class Term:
    def __init__(self, label, regex, binary_ok):
        self.label, self.regex, self.binary_ok = label, regex, binary_ok


def git(*args, binary=False):
    try:
        out = subprocess.run(["git", *args], capture_output=True, check=True).stdout
    except subprocess.CalledProcessError as e:
        sys.exit(f"privacy-check: git {' '.join(args)} failed: {e.stderr.decode('utf-8', 'replace').strip()}")
    return out if binary else out.decode("utf-8", "replace")


def word(value):
    return re.compile(r"(?<![A-Za-z0-9])" + re.escape(value) + r"(?![A-Za-z0-9])", re.I)


def local_user():
    try:
        name = getpass.getuser().strip()
    except Exception:  # no user name in this environment
        return None
    return name if len(name) >= 4 and name.lower() not in GENERIC_USERS else None


def host_name():
    name = socket.gethostname().split(".")[0].strip()
    return name if len(name) >= 4 and not GENERIC_HOST.fullmatch(name) else None


def load_terms():
    common = git("rev-parse", "--git-common-dir").strip()
    path = os.environ.get("PRIVATE_TERMS_FILE") or os.path.join(os.path.abspath(common), "info", "private-terms")
    terms = []
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            for n, line in enumerate(f, 1):
                t = line.strip()
                if not t or t.startswith("#"):
                    continue
                try:
                    if t.startswith("re:"):
                        terms.append(Term("private term", re.compile(t[3:]), False))
                    else:
                        terms.append(Term("private term", re.compile(re.escape(t), re.I), len(t) >= 5))
                except re.error as e:
                    sys.exit(f"privacy-check: bad pattern on line {n} of {path}: {e}")
    else:
        path = None
    for label, value in (("local user name", local_user()), ("host name", host_name())):
        if value:
            terms.append(Term(label, word(value), True))
    return terms, path


def email_ok(addr):
    a = addr.lower()
    local, _, domain = a.rpartition("@")
    if "noreply" in local or "no-reply" in local or domain.endswith("users.noreply.github.com"):
        return True
    if domain.rsplit(".", 1)[-1] in IMAGE_SUFFIXES:   # icon@2x.png is a file name
        return True
    return (a == "git@github.com" or domain in ("example.com", "example.org", "example.net")
            or domain.endswith((".example", ".invalid", ".test", ".localhost")))


def scan_text(where, data, terms, out):
    binary = b"\0" in data[:8000]
    text = data.decode("utf-8", "ignore")
    for n, line in enumerate(text.splitlines(), 1):
        if ALLOW_MARK in line:
            continue
        loc = where if binary else f"{where}:{n}"
        for t in terms:
            if binary and not t.binary_ok:
                continue
            for m in t.regex.finditer(line):
                out.append((loc, t.label, m.group(0)))
        for label, rx in GENERIC:
            if binary and label not in BINARY_SAFE:
                continue
            for m in rx.finditer(line):
                out.append((loc, label, m.group(0)))
        if not binary:
            for m in EMAIL.finditer(line):
                if not email_ok(m.group(0)):
                    out.append((loc, "email address", m.group(0)))


def scan_path(where, path, terms, out):
    if BLOCKED_FILES.search(path):
        out.append((where, "file that should not be committed", path))
    for t in terms:
        for m in t.regex.finditer(path):
            out.append((where, f"{t.label} in a file name", m.group(0)))


def scan_worktree(terms, out):
    root = git("rev-parse", "--show-toplevel").strip()
    for rel in git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0"):
        full = os.path.join(root, rel)
        if not rel or os.path.islink(full) or not os.path.isfile(full):
            continue
        scan_path(rel, rel, terms, out)
        with open(full, "rb") as f:
            scan_text(rel, f.read(), terms, out)


def commit_files(rev):
    parents = git("rev-list", "--parents", "-n", "1", rev).split()[1:]
    if parents:
        names = git("diff", "--name-only", "-z", "--diff-filter=ACMRT", parents[0], rev)
    else:
        names = git("diff-tree", "--root", "-r", "--no-commit-id", "--name-only", "-z", "--diff-filter=ACMRT", rev)
    return [p for p in names.split("\0") if p]


def scan_commit(rev, terms, out):
    short = git("rev-parse", "--short", rev).strip()
    an, ae, cn, ce, msg = git("show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce%x00%B", rev).split("\0", 4)
    for role, name, email in (("author", an, ae), ("committer", cn, ce)):
        if "noreply" not in email.lower() and "no-reply" not in email.lower():
            out.append((f"commit {short}", f"{role} email is not a noreply address", email))
        scan_text(f"commit {short} {role} name", name.encode(), terms, out)
    scan_text(f"commit {short} message", msg.encode(), terms, out)
    for path in commit_files(rev):
        scan_path(f"commit {short} {path}", path, terms, out)
        scan_text(f"commit {short} {path}", git("cat-file", "blob", f"{rev}:{path}", binary=True), terms, out)


def scan_range(spec, terms, out):
    for rev in git("rev-list", "--reverse", spec).split():
        scan_commit(rev, terms, out)


def commits_to_push(local_sha, remote_sha, remote):
    """Commits this push would publish, oldest first.

    An update skips what the remote it goes to already has, such as main merged into the branch.
    Another remote may be private, so being there does not count.
    """
    known = set(remote_sha) != {"0"} and subprocess.run(
        ["git", "cat-file", "-e", f"{remote_sha}^{{commit}}"], capture_output=True).returncode == 0
    if not known:
        published = ["--remotes"]
    elif remote:
        published = [remote_sha, f"--remotes={remote}"]
    else:
        published = [remote_sha]
    return git("rev-list", "--reverse", local_sha, "--not", *published).split()


def scan_pre_push(remote, terms, out):
    for line in sys.stdin:
        parts = line.split()
        if len(parts) != 4:
            continue
        local_ref, local_sha, remote_ref, remote_sha = parts
        if set(local_sha) == {"0"}:          # deleting a remote branch
            continue
        for ref in (local_ref, remote_ref):
            scan_path(f"branch {ref}", ref, terms, out)
        for rev in commits_to_push(local_sha, remote_sha, remote):
            scan_commit(rev, terms, out)


def mask(value):
    return value if len(value) <= 2 else value[:2] + "…" + f"({len(value)} chars)"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--commit", metavar="REV", help="check one commit")
    mode.add_argument("--range", metavar="A..B", help="check every commit in a range")
    mode.add_argument("--pre-push", metavar="REMOTE", nargs="?", const="",
                      help="read pre-push refs from stdin; REMOTE is the remote being pushed to")
    ap.add_argument("--show", action="store_true", help="print matches in full instead of masking them")
    a = ap.parse_args()

    terms, terms_path = load_terms()
    found = []
    if a.commit:
        scan_commit(a.commit, terms, found)
    elif a.range:
        scan_range(a.range, terms, found)
    elif a.pre_push is not None:
        scan_pre_push(a.pre_push, terms, found)
    else:
        scan_worktree(terms, found)

    if not terms_path:
        print("privacy-check: no private terms file, so only generic patterns were checked. "
              "List your own names and work terms in .git/info/private-terms (see AGENTS.md).", file=sys.stderr)
    found = list(dict.fromkeys(found))
    if not found:
        print("privacy-check: nothing found")
        return 0
    print(f"privacy-check: {len(found)} problem(s)", file=sys.stderr)
    for where, label, value in found:
        print(f"  {where}: {label}: {value if a.show else mask(value)}", file=sys.stderr)
    print("Rewrite or remove these. A line that must stay can carry the marker 'privacy-check: allow'.",
          file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
