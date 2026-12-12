"""Read a GitHub pull request and print an advisory, per-contributor CLA checklist."""
import argparse
import json
import subprocess

PHRASE = "I have read the Spunto Contributor License Agreement and I hereby sign the CLA"
BOTS = {"github-actions[bot]", "dependabot[bot]", "renovate[bot]"}


def checklist(authors, comments, maintainer):
    matches = {c["user"]["login"].lower(): c["html_url"] for c in comments
               if c.get("user") and c.get("body") == PHRASE}
    for login in sorted(set(authors)):
        if login.lower() == maintainer.lower():
            status = "Maintainer"
        elif login in BOTS:
            status = "Automation — confirm exemption manually"
        elif login.startswith("?"):
            status = "Resolve GitHub identity manually"
        else:
            status = matches.get(login.lower(), "Missing exact signature")
        yield login, status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("number", type=int)
    args = parser.parse_args()
    repo = "vitofico/spunto"
    pr = f"repos/{repo}/pulls/{args.number}"

    def get(endpoint):
        return json.loads(subprocess.check_output(["gh", "api", endpoint]))

    def pages(endpoint):
        return [item for page in json.loads(subprocess.check_output(
            ["gh", "api", "--paginate", "--slurp", endpoint])) for item in page]

    data = get(pr)
    head = data["head"]["sha"]
    authors = [data["user"]["login"] if data.get("user") else "? PR author"]
    commits = pages(f"{pr}/commits?per_page=100")
    if len(commits) != data["commits"]:
        authors.append("? incomplete commit listing")
    for commit in commits:
        author = commit.get("author")
        authors.append(author["login"] if author else "? " + commit["sha"])
        for line in commit["commit"]["message"].splitlines():
            if line.lower().startswith("co-authored-by:"):
                authors.append("? co-author on " + commit["sha"])
    comments = pages(f"repos/{repo}/issues/{args.number}/comments?per_page=100")
    if get(pr)["head"]["sha"] != head:
        raise SystemExit("PR head changed. Run again.")
    print(f"Advisory only. Review CLA v1.0 at {head}")
    for login, status in checklist(authors, comments, "vitofico"):
        print(f"{login} — {status}")


if __name__ == "__main__":
    main()
