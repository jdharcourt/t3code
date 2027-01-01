set -euo pipefail

tag=$1
# Both the build and publisher must use the exact reviewed main tree on push.
if [[ "$tag" == main && "${GITHUB_EVENT_NAME:-}" == push ]]; then
  test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
  test -z "$(git status --porcelain --untracked-files=no)"
  echo "nightly=$GITHUB_SHA" >> "$GITHUB_OUTPUT"
  echo "tree=$(git write-tree)" >> "$GITHUB_OUTPUT"
  exit 0
fi
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]{8}\.[0-9]+$ ]]
test -z "$(git status --porcelain --untracked-files=no)"
git fetch --no-tags https://github.com/pingdotgg/t3code.git "refs/tags/$tag"
nightly=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
if ! git merge-base --is-ancestor "$nightly" HEAD; then
  git -c user.name='T3 Code Nightly' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' merge --no-ff --no-commit "$nightly" || {
    git rev-parse --verify MERGE_HEAD >/dev/null
  }
  git restore --source=HEAD --staged --worktree -- .github/workflows .github/scripts/t3code-nightly.sh packaging/t3code README.md
  test -z "$(git ls-files -u)"
fi
echo "nightly=$nightly" >> "$GITHUB_OUTPUT"
echo "tree=$(git write-tree)" >> "$GITHUB_OUTPUT"
