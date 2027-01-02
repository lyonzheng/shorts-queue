# Shorts Queue workflow

## Owner's standing authorization

The repository owner has explicitly authorized agents to commit verified requested changes directly to `main` and push them to GitHub, and to merge completed pull requests targeting `main`, without asking for a separate deployment or merge confirmation each time. Prefer direct commits to `main` for routine requested work; creating a pull request is optional, not required. This authorization applies only to this repository and the changes the user requests. Do not force-push, bypass branch protection, overwrite unrelated changes, or bypass any platform safety or approval requirements.

## Verification and deployment

Test changes before committing. Commit them and push to GitHub `main`, which deploys the live site through GitHub Pages.

In the primary local Shorts Queue checkout, run `git pull --ff-only origin main` and verify the deployed commit is present locally. Preserve existing local changes if a fast-forward pull is blocked.

Wait for the GitHub Pages deployment to succeed and verify the live change at https://lyonzheng.github.io/shorts-queue/ before reporting completion. Report any sync or deployment blocker.
