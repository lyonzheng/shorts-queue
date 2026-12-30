# Shorts Queue workflow

After verifying a requested change, commit it and push it to GitHub main, which deploys the live site through GitHub Pages.

In the primary local Shorts Queue checkout, run `git pull --ff-only origin main` and verify the deployed commit is present locally. Preserve existing local changes if a fast-forward pull is blocked.

Wait for the GitHub Pages deployment to succeed and verify the live change at https://lyonzheng.github.io/shorts-queue/ before reporting completion. Report any sync or deployment blocker.
