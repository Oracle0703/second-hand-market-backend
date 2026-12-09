"""Resolve the latest verified furniture staging run for a manual promotion."""

import json
import os
import re
import urllib.error
import urllib.request


REPOSITORY = "Oracle0703/second-hand-market-backend"
API = f"https://api.github.com/repos/{REPOSITORY}/actions"


def get(path):
    request = urllib.request.Request(API + path, headers={
        "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
        "Accept": "application/vnd.github+json",
    })
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"GitHub Actions lookup failed (HTTP {error.code})") from None
    except (OSError, ValueError):
        raise SystemExit("GitHub Actions lookup failed") from None


def verified_run(run, sha):
    run_id = run["id"]
    if (type(run_id) is not int or run_id <= 0
            or run["repository"]["full_name"] != REPOSITORY
            or run["head_repository"]["full_name"] != REPOSITORY
            or run["path"] != ".github/workflows/deploy.yml"
            or run["event"] != "workflow_run" or run["head_branch"] != "main"
            or run["head_sha"] != sha or run["status"] != "completed"
            or run["conclusion"] != "success"):
        return False

    # A successful workflow can include a skipped staging job.
    jobs = get(f"/runs/{run_id}/jobs?filter=latest&per_page=100")["jobs"]
    if not any(job["name"] == "staging" and job["status"] == "completed"
               and job["conclusion"] == "success" and job["head_sha"] == sha
               and job["run_id"] == run_id and job["run_attempt"] == run["run_attempt"]
               for job in jobs):
        return False

    artifacts = get(f"/runs/{run_id}/artifacts?per_page=100")["artifacts"]
    for name in (f"staging-receipt-{sha}", f"frontend-{sha}"):
        matches = [a for a in artifacts if a["name"] == name and a["expired"] is False]
        if len(matches) != 1:
            return False
        source = matches[0]["workflow_run"]
        if source["id"] != run_id or source["head_sha"] != sha:
            return False
    return True


def main():
    if (os.getenv("GITHUB_EVENT_NAME") != "workflow_dispatch"
            or os.getenv("GITHUB_REF") != "refs/heads/main"
            or os.getenv("GITHUB_REPOSITORY") != REPOSITORY):
        raise SystemExit("Promotion requires a manual dispatch on the furniture main branch")
    sha = os.getenv("REVISION", "")
    if not re.fullmatch("[0-9a-f]{40}", sha):
        raise SystemExit("REVISION must be a full lowercase commit SHA")
    if not os.getenv("GITHUB_TOKEN") or not os.getenv("GITHUB_OUTPUT"):
        raise SystemExit("Missing GitHub Actions credentials or output file")

    query = f"head_sha={sha}&branch=main&event=workflow_run&status=success&per_page=100"
    runs = get(f"/workflows/deploy.yml/runs?{query}")["workflow_runs"]
    for run in sorted(runs, key=lambda item: item["run_number"], reverse=True):
        if verified_run(run, sha):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"run_id={run['id']}\n")
            print(f"Verified staging run {run['id']} for {sha}")
            return
    raise SystemExit("No successful staging run with both unexpired release artifacts for this SHA")


if __name__ == "__main__":
    main()
