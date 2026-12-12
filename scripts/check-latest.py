"""Report a repair that needs a manual Latest badge change. Never change releases."""
import re
import subprocess
import sys
from urllib.parse import quote


def warning(repo, repaired, tags, latest):
    stable = [tag for tag in tags if re.fullmatch(r"android/\d{4}\.\d{2}\.\d{2}\.[1-9]\d*", tag)]
    if not stable or repaired != max(stable, key=lambda tag: tuple(map(int, tag[8:].split(".")))) or latest == repaired:
        return None
    apk = f"https://github.com/{repo}/releases/download/{quote(repaired, safe='')}/spunto-{repaired[8:]}.apk"
    return f"Newest Android repair is not Latest. Verify the repaired APK at {apk} and mark {repaired} Latest in the release editor."


if __name__ == "__main__":
    repo, tag = sys.argv[1:]
    tags = subprocess.check_output(["git", "tag", "--list", "android/*"], text=True).splitlines()
    result = subprocess.run(["gh", "api", f"repos/{repo}/releases/latest", "--jq", ".tag_name"], capture_output=True, text=True)
    if result.returncode:
        print("::warning::Could not confirm the Latest badge. Review it manually.")
    message = warning(repo, tag, tags, result.stdout.strip())
    if message:
        print(f"::warning::{message}")
