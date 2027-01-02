#!/usr/bin/env python3
# tags: ai

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


REVERSE = True
BAR_CHAR = "━"

RESET = "\033[0m"
BOLD = "\033[1m"
DEFAULT_FG = "\033[39m"
DEFAULT_BG = "\033[49m"

USAGE_FG = "\033[38;5;1m"
USAGE_BG = "\033[48;5;1m"

TIME_FG = "\033[38;5;239m"
TIME_BG = "\033[48;5;239m"

USE_COLOR = (
    sys.stdout.isatty()
    and "NO_COLOR" not in os.environ
    and os.environ.get("TERM") != "dumb"
)


def parse_arguments():
    parser = argparse.ArgumentParser(
        description="Display Codex, Claude, and Antigravity usage limits."
    )

    parser.add_argument(
        "--json",
        action="store_true",
        help="Output machine-readable JSON.",
    )

    parser.add_argument(
        "--provider",
        choices=("codex", "claude", "antigravity", "google", "agy"),
        help="Only query the selected provider.",
    )

    parser.add_argument(
        "--context",
        choices=("session", "week"),
        help="Only show the selected limit window.",
    )

    parser.add_argument(
        "--no-refresh",
        action="store_true",
        help="Skip blocking external credential refreshes.",
    )

    parser.add_argument(
        "--cached",
        type=int,
        metavar="SECONDS",
        help="Serve from disk cache when younger than SECONDS and refresh stale entries in background.",
    )

    parser.add_argument(
        "--bg",
        action="store_true",
        help="On cache miss with --cached, spawn background refresh and return immediately.",
    )

    parser.add_argument(
        "--refresh-cache",
        action="store_true",
        help=argparse.SUPPRESS,
    )

    return parser.parse_args()


def clamp(value, minimum=0.0, maximum=100.0):
    return max(minimum, min(maximum, value))


def get_json(url, headers, method="GET", data=None):
    request = Request(
        url,
        headers=headers,
        data=data,
        method=method,
    )

    try:
        with urlopen(request, timeout=20) as response:
            encoding = response.headers.get_content_charset() or "utf-8"
            return json.loads(response.read().decode(encoding))

    except HTTPError as error:
        body = error.read().decode(
            "utf-8",
            errors="replace",
        ).strip()

        if error.code in (401, 403):
            raise RuntimeError(
                f"authentication failed: HTTP {error.code}; log in again"
            ) from error

        raise RuntimeError(
            f"HTTP {error.code}: {body[:300] or error.reason}"
        ) from error

    except URLError as error:
        raise RuntimeError(
            f"network error: {error.reason}"
        ) from error


def parse_reset(value):
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(
            value,
            timezone.utc,
        )

    if isinstance(value, str):
        value = value.strip()

        try:
            return datetime.fromtimestamp(
                float(value),
                timezone.utc,
            )
        except ValueError:
            normalized = re.sub(
                r"(\.\d{6})\d+",
                r"\1",
                value.replace("Z", "+00:00"),
            )
            return datetime.fromisoformat(
                normalized
            ).astimezone(timezone.utc)

    raise ValueError(
        f"invalid reset time: {value!r}"
    )


def reset_seconds(reset_at):
    remaining = (
        parse_reset(reset_at)
        - datetime.now(timezone.utc)
    )

    return max(
        0,
        math.ceil(remaining.total_seconds()),
    )


def reset_text(reset_at):
    seconds = reset_seconds(reset_at)

    days, seconds = divmod(seconds, 86400)
    hours, seconds = divmod(seconds, 3600)
    minutes, seconds = divmod(seconds, 60)

    if days:
        return f"in {days}d {hours}h"

    if hours:
        return f"in {hours}h {minutes}m"

    if minutes:
        return f"in {minutes}m {seconds}s"

    return f"in {seconds}s"


def reset_iso(reset_at):
    return (
        parse_reset(reset_at)
        .isoformat()
        .replace("+00:00", "Z")
    )


def time_left_percent(reset_at, window_seconds):
    return clamp(
        reset_seconds(reset_at)
        / float(window_seconds)
        * 100.0
    )


def overlay_bar(
    usage_left,
    time_left,
    width,
    reverse=REVERSE,
):
    usage_cells = round(
        width * clamp(usage_left) / 100
    )

    time_cells = round(
        width * clamp(time_left) / 100
    )

    output = [RESET, "|"]

    for index in range(width):
        usage_active = index < usage_cells
        time_active = index < time_cells

        if not USE_COLOR:
            if usage_active and time_active:
                output.append(BAR_CHAR)
            elif usage_active:
                output.append("·" if reverse else BAR_CHAR)
            elif time_active:
                output.append(BAR_CHAR if reverse else "·")
            else:
                output.append(" ")

            continue

        if reverse:
            output.append(
                USAGE_BG if usage_active else DEFAULT_BG
            )

            if time_active:
                output.append(TIME_FG)
                output.append(BAR_CHAR)
            else:
                output.append(DEFAULT_FG)
                output.append(" ")

        else:
            output.append(
                TIME_BG if time_active else DEFAULT_BG
            )

            if usage_active:
                output.append(USAGE_FG)
                output.append(BAR_CHAR)
            else:
                output.append(DEFAULT_FG)
                output.append(" ")

    output.extend([RESET, "|"])

    return "".join(output)


def codex_auth_path():
    codex_home = Path(
        os.environ.get(
            "CODEX_HOME",
            "~/.codex",
        )
    ).expanduser()

    return codex_home / "auth.json"


def load_codex_credentials():
    path = codex_auth_path()

    if not path.exists():
        raise RuntimeError(
            f"{path} does not exist; run `codex login`"
        )

    try:
        data = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"failed to read {path}: {error}") from error
    tokens = data.get("tokens") or {}

    access_token = (
        tokens.get("access_token")
        or tokens.get("accessToken")
    )

    account_id = (
        tokens.get("account_id")
        or tokens.get("accountId")
    )

    if not access_token:
        raise RuntimeError(
            f"no Codex OAuth access token found in {path}"
        )

    return access_token, account_id


def fetch_codex():
    access_token, account_id = load_codex_credentials()

    headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/json",
        "User-Agent": "ailimit/1.0",
    }

    if account_id:
        headers["ChatGPT-Account-Id"] = account_id

    data = get_json(
        "https://chatgpt.com/backend-api/wham/usage",
        headers,
    )

    rate_limit = data.get("rate_limit") or {}
    primary = rate_limit.get("primary_window")
    secondary = rate_limit.get("secondary_window")

    session_data = None
    weekly_data = None

    for window in (primary, secondary):
        if not window or not isinstance(window, dict):
            continue
        win_seconds = int(window.get("limit_window_seconds") or 0)
        if win_seconds >= 86400:
            weekly_data = window
        else:
            session_data = window

    if not session_data and not weekly_data:
        raise RuntimeError(
            "Codex response did not contain usage limits"
        )

    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    provider = {
        "id": "codex",
        "name": "Codex",
    }

    if session_data and session_data.get("used_percent") is not None:
        provider["session"] = {
            "left": clamp(
                100.0 - float(session_data.get("used_percent") or 0.0)
            ),
            "reset": session_data.get("reset_at") or now_iso,
            "window": int(
                session_data.get("limit_window_seconds") or (5 * 60 * 60)
            ),
        }

    if weekly_data and weekly_data.get("used_percent") is not None:
        provider["weekly"] = {
            "left": clamp(
                100.0 - float(weekly_data.get("used_percent") or 0.0)
            ),
            "reset": weekly_data.get("reset_at") or now_iso,
            "window": int(
                weekly_data.get("limit_window_seconds") or (7 * 24 * 60 * 60)
            ),
        }

    return provider


def claude_credentials_path():
    root = os.environ.get(
        "CLAUDE_CONFIG_DIR",
        "~/.claude",
    )

    root = root.split(",", maxsplit=1)[0]

    return (
        Path(root).expanduser()
        / ".credentials.json"
    )


def load_claude_credentials():
    path = claude_credentials_path()

    if not path.exists():
        raise RuntimeError(
            f"{path} does not exist; run `claude login`"
        )

    try:
        data = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"failed to read {path}: {error}") from error
    oauth = data.get("claudeAiOauth") or {}
    access_token = oauth.get("accessToken")

    if not access_token:
        raise RuntimeError(
            f"no Claude OAuth access token found in {path}"
        )

    return access_token


def fetch_claude():
    access_token = load_claude_credentials()

    data = get_json(
        "https://api.anthropic.com/api/oauth/usage",
        {
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
            "anthropic-beta": "oauth-2025-04-20",
            "User-Agent": "claude-code/2.1.0",
        },
    )

    session = data.get("five_hour")
    weekly = data.get("seven_day")
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    provider = {
        "id": "claude",
        "name": "Claude",
    }

    if isinstance(session, dict) and session.get("utilization") is not None:
        provider["session"] = {
            "left": clamp(
                100.0 - float(session["utilization"])
            ),
            "reset": session.get("resets_at") or now_iso,
            "window": 5 * 60 * 60,
        }

    if isinstance(weekly, dict) and weekly.get("utilization") is not None:
        provider["weekly"] = {
            "left": clamp(
                100.0 - float(weekly["utilization"])
            ),
            "reset": weekly.get("resets_at") or now_iso,
            "window": 7 * 24 * 60 * 60,
        }

    if "session" not in provider and "weekly" not in provider:
        raise RuntimeError(
            "Claude response did not contain usage limits"
        )

    return provider


ANTIGRAVITY_USER_AGENT = "antigravity/hub/2.24.0"
ANTIGRAVITY_ENDPOINTS = (
    "https://daily-cloudcode-pa.googleapis.com",
    "https://cloudcode-pa.googleapis.com",
)


def antigravity_credentials_path():
    path = Path(
        os.environ.get(
            "ANTIGRAVITY_CONFIG_DIR",
            "~/.gemini/antigravity-cli",
        )
    ).expanduser() / "antigravity-oauth-token"
    return path


def load_antigravity_keyring():
    commands = []
    if shutil.which("secret-tool"):
        commands.append(
            [
                "secret-tool",
                "lookup",
                "service",
                "gemini",
                "username",
                "antigravity",
            ]
        )
    if sys.platform == "darwin" and shutil.which("security"):
        commands.append(
            [
                "security",
                "find-generic-password",
                "-s",
                "gemini",
                "-a",
                "antigravity",
                "-w",
            ]
        )

    for cmd in commands:
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=5,
            )
        except (OSError, subprocess.SubprocessError):
            continue

        if result.returncode == 0 and result.stdout.strip():
            try:
                return json.loads(result.stdout.strip())
            except json.JSONDecodeError:
                continue

    return None


def load_antigravity_file():
    candidates = [
        antigravity_credentials_path(),
        Path("~/.gemini/antigravity-oauth-token").expanduser(),
    ]

    for path in candidates:
        if path.exists():
            try:
                return json.loads(path.read_text())
            except (OSError, json.JSONDecodeError):
                continue

    return None


def refresh_antigravity_credentials():
    agy_bin = shutil.which("agy")
    if not agy_bin:
        return False

    try:
        result = subprocess.run(
            [agy_bin, "models"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
        )
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def token_is_expired(expiry, margin_seconds=30):
    if not expiry:
        return False

    try:
        return reset_seconds(expiry) <= margin_seconds
    except ValueError:
        return False


def load_antigravity_credentials(allow_refresh=True):
    loaders = (
        (load_antigravity_file, load_antigravity_keyring)
        if "ANTIGRAVITY_CONFIG_DIR" in os.environ
        else (load_antigravity_keyring, load_antigravity_file)
    )

    data = None
    for loader in loaders:
        data = loader()
        if data:
            break

    if not data:
        raise RuntimeError(
            "no Antigravity credentials found in keyring or "
            f"{antigravity_credentials_path()}; log in to Antigravity"
        )

    token_obj = data.get("token") or data
    access_token = token_obj.get("access_token")
    expiry = token_obj.get("expiry")

    if (not access_token or token_is_expired(expiry)) and allow_refresh:
        if refresh_antigravity_credentials():
            return load_antigravity_credentials(allow_refresh=False)

    if not access_token:
        raise RuntimeError(
            "no Antigravity OAuth access token found; log in to Antigravity"
        )

    return access_token


def _parse_antigravity_group(group, now_iso):
    weekly_info = None

    for bucket in group.get("buckets") or []:
        window_type = bucket.get("window", "").lower()
        bucket_id = bucket.get("bucketId", "").lower()
        display_name = bucket.get("displayName", "").lower()

        if "weekly" in window_type or "weekly" in bucket_id or "week" in display_name:
            weekly_info = bucket

    if not weekly_info:
        return None

    return {
        "id": "antigravity",
        "name": "Antigravity",
        "weekly": {
            "left": clamp(
                float(weekly_info.get("remainingFraction", 0.0)) * 100.0
            ),
            "reset": weekly_info.get("resetTime") or now_iso,
            "window": 7 * 24 * 60 * 60,
        },
    }


def _fetch_antigravity_with_token(access_token):
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
        "User-Agent": ANTIGRAVITY_USER_AGENT,
    }

    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    fallback_group = None
    last_error = None

    for base_url in ANTIGRAVITY_ENDPOINTS:
        try:
            data = get_json(
                f"{base_url}/v1internal:retrieveUserQuotaSummary",
                headers,
                method="POST",
                data=b"{}",
            )
        except RuntimeError as error:
            if "authentication failed" in str(error):
                raise
            last_error = error
            continue

        groups = data.get("groups") or []
        gemini_group = None
        for group in groups:
            name = group.get("displayName", "").lower()
            bucket_ids = " ".join(
                bucket.get("bucketId", "").lower()
                for bucket in group.get("buckets") or []
            )
            if "gemini" in name or "gemini" in bucket_ids:
                gemini_group = group
                break

        if gemini_group:
            parsed = _parse_antigravity_group(gemini_group, now_iso)
            if parsed:
                return parsed

        if not fallback_group and groups:
            fallback_group = groups[0]

    if fallback_group:
        parsed = _parse_antigravity_group(fallback_group, now_iso)
        if parsed:
            return parsed

    if last_error:
        raise last_error

    raise RuntimeError(
        "Antigravity response did not contain weekly quota information"
    )


def fetch_antigravity(allow_refresh=True):
    access_token = load_antigravity_credentials(allow_refresh=allow_refresh)

    try:
        return _fetch_antigravity_with_token(access_token)
    except RuntimeError as error:
        if allow_refresh and "authentication failed" in str(error) and refresh_antigravity_credentials():
            access_token = load_antigravity_credentials(allow_refresh=False)
            return _fetch_antigravity_with_token(access_token)
        raise


def bar_width():
    terminal_width = shutil.get_terminal_size(
        fallback=(120, 24)
    ).columns

    return max(
        25,
        min(
            50,
            terminal_width - 50,
        ),
    )


def selected_contexts(context):
    if context == "session":
        return (("Session", "session"),)

    if context == "week":
        return (("Weekly", "weekly"),)

    return (
        ("Session", "session"),
        ("Weekly", "weekly"),
    )


def show_provider(provider, context):
    width = bar_width()

    if USE_COLOR:
        print(
            f"{BOLD}"
            f"{provider['name']}"
            f"{RESET}"
        )
    else:
        print(provider["name"])

    for label, key in selected_contexts(context):
        if key not in provider:
            continue
        limit = provider[key]
        usage_left = limit["left"]

        time_left = time_left_percent(
            limit["reset"],
            limit["window"],
        )

        progress = overlay_bar(
            usage_left,
            time_left,
            width,
        )

        print(
            f"{label:<8}"
            f"{usage_left:3.0f}%  "
            f"{progress}  "
            f"{reset_text(limit['reset'])}"
        )

    print()


def json_limit(limit):
    return {
        "remaining_percent": round(
            limit["left"],
            2,
        ),
        "time_remaining_percent": round(
            time_left_percent(
                limit["reset"],
                limit["window"],
            ),
            2,
        ),
        "reset_at": reset_iso(
            limit["reset"]
        ),
        "reset_in_seconds": reset_seconds(
            limit["reset"]
        ),
        "window_seconds": limit["window"],
    }


def json_provider(provider, context):
    output = {}

    for _, key in selected_contexts(context):
        if key in provider:
            output[key] = json_limit(
                provider[key]
            )

    return output


def cache_dir():
    base = os.environ.get("XDG_CACHE_HOME")
    root = Path(base).expanduser() if base else Path.home() / ".cache"
    return root / "ailimit"


def canonical_provider(provider):
    if provider in ("google", "agy"):
        return "antigravity"
    return provider


def cache_path(provider_id):
    return cache_dir() / f"{canonical_provider(provider_id)}.json"


def read_cache_entry(provider_id):
    path = cache_path(provider_id)
    if not path.exists():
        return None, None
    try:
        age = max(0.0, datetime.now(timezone.utc).timestamp() - path.stat().st_mtime)
        data = json.loads(path.read_text())
        if isinstance(data, dict) and data.get("id"):
            return data, age
    except (OSError, json.JSONDecodeError):
        pass
    return None, None


def write_cache_entry(provider_id, provider_data):
    cdir = cache_dir()
    try:
        cdir.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = cache_path(provider_id)
        tmp = cdir / f".{canonical_provider(provider_id)}.{os.getpid()}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, json.dumps(provider_data, separators=(",", ":")).encode("utf-8"))
        finally:
            os.close(fd)
        os.replace(tmp, target)
    except OSError:
        pass


def spawn_cache_refresh(provider_id, no_refresh):
    cdir = cache_dir()
    try:
        cdir.mkdir(parents=True, exist_ok=True, mode=0o700)
        lock = cdir / f".{canonical_provider(provider_id)}.lock"
        if lock.exists():
            try:
                lock_age = datetime.now(timezone.utc).timestamp() - lock.stat().st_mtime
                if lock_age < 30:
                    return
                lock.unlink(missing_ok=True)
            except OSError:
                return
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
    except OSError:
        return

    cmd = [sys.executable, os.path.abspath(__file__), "--provider", canonical_provider(provider_id), "--refresh-cache"]
    if no_refresh:
        cmd.append("--no-refresh")
    try:
        subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        try:
            lock.unlink(missing_ok=True)
        except OSError:
            pass


def selected_fetchers(provider, no_refresh=False):
    ag_fetcher = (lambda: fetch_antigravity(allow_refresh=not no_refresh))
    fetchers = {
        "codex": fetch_codex,
        "claude": fetch_claude,
        "antigravity": ag_fetcher,
        "google": ag_fetcher,
        "agy": ag_fetcher,
    }

    if provider:
        return (
            (provider, fetchers[provider]),
        )

    return (
        ("codex", fetch_codex),
        ("claude", fetch_claude),
        ("antigravity", ag_fetcher),
    )


def main():
    args = parse_arguments()

    if args.refresh_cache and args.provider:
        canon = canonical_provider(args.provider)
        lock = cache_dir() / f".{canon}.lock"
        try:
            _, fetcher = selected_fetchers(canon, no_refresh=args.no_refresh)[0]
            data = fetcher()
            write_cache_entry(canon, data)
        except Exception:
            pass
        finally:
            try:
                lock.unlink(missing_ok=True)
            except OSError:
                pass
        raise SystemExit(0)

    providers = {}
    errors = {}

    for provider_id, fetcher in selected_fetchers(
        args.provider,
        no_refresh=args.no_refresh,
    ):
        if args.cached is not None and args.cached > 0:
            cached_data, age = read_cache_entry(provider_id)
            if cached_data is not None:
                providers[provider_id] = cached_data
                if age is None or age >= args.cached:
                    spawn_cache_refresh(provider_id, args.no_refresh)
                continue
            if args.bg:
                spawn_cache_refresh(provider_id, args.no_refresh)
                continue
        try:
            data = fetcher()
            providers[provider_id] = data
            write_cache_entry(provider_id, data)

        except Exception as error:
            errors[provider_id] = str(error)

    if args.json:
        output = {
            "generated_at": (
                datetime.now(timezone.utc)
                .isoformat()
                .replace("+00:00", "Z")
            ),
            "providers": {
                provider_id: json_provider(
                    provider,
                    args.context,
                )
                for provider_id, provider in providers.items()
            },
            "errors": errors,
        }

        print(
            json.dumps(
                output,
                separators=(",", ":"),
            )
        )

    else:
        for provider_id, _ in selected_fetchers(
            args.provider
        ):
            provider = providers.get(
                provider_id
            )

            if provider:
                show_provider(
                    provider,
                    args.context,
                )

            elif provider_id in errors:
                print(
                    f"{provider_id.title()}: "
                    f"{errors[provider_id]}",
                    file=sys.stderr,
                )

    raise SystemExit(
        1 if not providers else 0
    )


if __name__ == "__main__":
    main()
