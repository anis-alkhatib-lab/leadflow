# Publish portfolio updates

The public repository is maintained from a separate clone. Keep the development checkout and its history, requirements, local agent files and runtime data in the development workspace. Start each update from the current public branch.

```sh
git clone https://github.com/anis-alkhatib-lab/leadflow.git leadflow-publication
cd leadflow-publication
git pull --ff-only origin main
```

When reusing the publication clone, run only the pull. Copy reviewed source, migrations, lockfiles, public scripts, docs and screenshots into that checkout. If exporting an installed workflow, follow the [automation publication procedure](../n8n/README.md#publish-workflow-updates).

```sh
git status --short --ignored
git ls-files -ci --exclude-standard
git add -- <reviewed-paths>
git diff --cached --check
git diff --cached --name-status
git diff --cached
```

Review the tracked tree and history for secrets and private files. Run the tests documented in the [main README](../README.md#run-locally) and [automation guide](../n8n/README.md#verification). Use the GitHub account's no-reply address for public commit metadata.

```sh
git commit -m "Update LeadFlow portfolio"
git fetch origin main
git merge --ff-only origin/main
git push origin HEAD:main
gh run list --workflow ci.yml --limit 3
```

If the branch has diverged, incorporate remote changes and review the combined result before pushing. Use a pull request if branch rules require one. After the push, verify the CI run, GitHub README, screenshot links and accessible workflow exports.
