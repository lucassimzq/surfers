#!/bin/sh
# Brings the current branch up to date with its remote branch, fast-forward only.
# It never merges, rebases, stashes or touches uncommitted changes: if git cannot fast-forward
# safely, nothing changes and it says why. `make app-dev` then builds the code you already have.
# Exit 0: up to date. Exit 1: could not check (offline, no remote branch): `make app-dev` builds what you have.
# Exit 2: the remote has changes this code is missing and they cannot be brought in safely: `make app-dev` stops,
# because the app it built would be missing them without saying so. Used by `make app-dev`.
set -u
warn() { printf '\n!! %s\n!! Building the code you have instead.\n\n' "$*"; exit 1; }

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || warn "This folder is not a git checkout, so there is nothing to pull."
branch=$(git symbolic-ref --short -q HEAD) || warn "No branch is checked out (detached HEAD), so not pulling."
upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null) ||
  warn "Branch $branch has no remote branch to pull from (set one with: git push -u origin $branch)."

if [ "$branch" != main ]; then
  printf '\n!! You are on branch %s, not main, so this pulls %s and builds that branch.\n!! For the latest main instead: git switch main, then make app-dev again.\n\n' "$branch" "$upstream"
fi
echo "Pulling $upstream into $branch (fast-forward only)"
git fetch --quiet || warn "git fetch failed (offline?)."
if [ "$(git rev-list --count "HEAD..@{u}")" = 0 ]; then
  echo "Already up to date."
  exit 0
fi
# Refuses, without changing anything, when your branch has commits the remote does not
# (it would need a merge) or when an incoming change touches a file you edited.
if git -c advice.diverging=false merge --ff-only --quiet '@{u}'; then
  echo "Updated to $(git log -1 --format='%h %s')"
  exit 0
fi
missing=$(git rev-list --count "HEAD..@{u}")
extra=$(git rev-list --count "@{u}..HEAD")
printf '\n!! Not building: this code is missing %s change(s) from %s, and git could not bring them in safely.\n' "$missing" "$upstream"
git log --format='!!   missing: %s' "HEAD..@{u}" | head -10
if [ "$extra" != 0 ]; then
  printf '!! %s has %s commit(s) that %s does not have, so it needs a merge:\n' "$branch" "$extra" "$upstream"
  printf '!!   git merge %s      (then make app-dev again)\n' "$upstream"
else
  printf '!! A file you changed is in the way (see git'"'"'s message above). Commit or put the change aside, then make app-dev again.\n'
fi
printf '!! To build the code you have anyway, without these changes: make dev-app app-open\n\n'
exit 2
