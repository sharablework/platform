# Public Launch Runbook (Moving to Organization Repos with Clean History)

> **Status:** The initial public launch to `github.com/sharablework/platform` and the extraction of official connectors into `github.com/sharablework/connectors` are **complete** (December 2026). Keep this runbook as a reference for standing up fresh organization forks or re-bootstrapping AWS cells.

Use this checklist when moving `platform` from a private prototype repository to a public GitHub organization (`github.com/sharablework/platform`) with a fresh, single-commit git history.

---

## 1. Pre-Flight Verification

Before creating the clean public commit, verify from the repository root:

```sh
# 1. Confirm no ignored/local secrets or artifacts are tracked by git
git ls-files | grep -E '(\.env$|dev\.tfvars$|\.tfstate|\.tfplan|\.pem$|\.key$|^\.openchamber/|^\.claude/)' || echo "Clean"

# 2. Confirm all checks and package builds pass
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @sharablework/web build && pnpm --filter @sharablework/web budget
pnpm bundle:api
pnpm build:packages
pnpm publish:packages --dry-run
tofu fmt -check -recursive deploy
```

> **Note on `repository.url` in publishable packages:** The 10 Apache-2.0 packages (`packages/{expressions,metadata,connector-sdk,extension-sdk,cli}` and `connectors/*`) currently set `"repository.url": "https://github.com/sharablework/platform.git"`. If your GitHub organization slug differs from `sharablework`, update those URLs before tagging `v0.1.0`.

---

## 2. Create a Clean Public Repository with Fresh Git History

Starting from a clean orphan branch guarantees that zero prior commit messages, personal author emails, old codenames, or previously deleted files (`dev.tfvars`, scratch screenshots) exist in the public git history.

```sh
# 1. Ensure you have your desired public git author identity configured
git config user.name "Your Public Name"
git config user.email "you@sharable.work"

# 2. Create an orphan branch containing ONLY the current clean working tree
git checkout --orphan public-main

# 3. Stage all non-ignored files (verify `.gitignore` excludes .env, *.tfvars, *.tfplan, dist/, .sharable/, .openchamber/, .claude/)
git add -A
git status --short | head -n 40

# 4. Create the clean initial commit
git commit -m "Initial public release of Sharable Platform"

# 5. Replace local main and point origin to the new GitHub organization repository
git branch -D main
git branch -m main
git remote set-url origin https://github.com/sharablework/platform.git
git push -u origin main
```

*(If you want to keep an archive of the private prototype history, keep the original private repo untouched or push the old branch to a separate private backup remote before running `git branch -D main`.)*

---

## 3. Configure the Public Organization Repository on GitHub

1. **Security & Governance (Settings → Code security & analysis):**
   - Enable **Private vulnerability reporting** (linked from `SECURITY.md`)
   - Enable **Secret scanning** and **Push protection**
   - Enable **Dependabot alerts** and **Dependabot security updates** (`.github/dependabot.yml` is already configured)
2. **Branch Protection (Settings → Rules → Rulesets for `main`):**
   - Require pull requests before merging
   - Require status checks to pass (`Lint, typecheck, test, build`, `UI checks`, `API image`, `OpenTofu`)
   - Block force pushes and branch deletion
3. **CLA Bot (Optional):**
   - Install [CLA Assistant](https://cla-assistant.io/) or a GitHub Action CLA checker pointing at `CLA.md` so external PRs automatically record agreement.
4. **npm Publishing Secret (Settings → Secrets and variables → Actions → Secrets):**
   - Add **`NPM_TOKEN`** (a Granular Access Token for the `@sharablework` npm organization with package publish rights).
   - After publishing `0.1.0`, you can optionally switch each package on npmjs.com to **Trusted Publishing (OIDC)** pointing at `publish-packages.yml` and remove `NPM_TOKEN`.

---

## 4. Re-Point AWS Bootstrap & Deploy Infrastructure (Fresh Cell)

Because the repository moved to a new GitHub organization and the AWS resource prefix is now `sharable-*`, apply a fresh bootstrap stack for the organization repo (see [`docs/AWS_DEPLOYMENT.md`](AWS_DEPLOYMENT.md)):

1. Find your new organization repository's numeric GitHub IDs (required for GitHub Actions OIDC):
   ```sh
   gh api repos/sharablework/platform --jq '{owner: .owner.id, repository: .id}'
   ```
2. Update `deploy/bootstrap/terraform.tfvars` (gitignored) with:
   ```hcl
   region            = "us-east-2"
   github_repository = "sharablework/platform"
   github_ids = {
     owner      = <owner-id>
     repository = <repo-id>
   }
   environments = ["dev"]
   ```
3. Apply `deploy/bootstrap` and copy the 6 outputs from `tofu output github_variables` into GitHub **Settings → Secrets and variables → Actions → Variables** (`AWS_REGION`, `AWS_PLAN_ROLE`, `AWS_INFRA_ROLE`, `AWS_RELEASE_ROLE`, `TF_STATE_BUCKET`, `TF_STATE_KMS_KEY`).
4. Create the `dev` environment under **Settings → Environments**.
5. Copy `deploy/cells/dev/dev.tfvars.example` to `deploy/cells/dev/dev.tfvars` (stays local/gitignored) for manual applies, or configure cell defaults as desired.

---

## 5. Publish `@sharablework/*` `0.1.0` & Extract `connectors`

1. **Publish `0.1.0` from `sharablework/platform`:**
   - Either run **Actions → Publish npm packages → Run workflow** (`dry_run: true` first, then `dry_run: false`), **or** push the release tag:
     ```sh
     git tag v0.1.0
     git push origin v0.1.0
     ```
2. **Extract `connectors/*` into `github.com/sharablework/connectors` (Apache-2.0):**
   - Follow [`docs/PUBLISHING_AND_CONNECTORS.md`](PUBLISHING_AND_CONNECTORS.md) §4 to move `connectors/*` into the standalone Apache-2.0 repository and switch `packages/api` and `packages/test` to consume `@sharablework/connector-*` from npm.
