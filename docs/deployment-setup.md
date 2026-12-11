# Deployment setup: GitHub to Azure

This is the one-time setup that makes a push to `main` deploy Subs to Azure. Work
through it top to bottom. Each part ends with a check; don't continue until it
passes.

```
your machine ──git push──▶ GitHub (main)
                              │
                              ▼  GitHub Actions: deploy.yml
                           build ──▶ dev ──▶ production (waits for your approval)
                                      │          │
                       OIDC token ────┘          └──── OIDC token
                       (no stored password)
                                      ▼          ▼
                                 Azure: subs-dev   Azure: subs-prod
```

GitHub signs in to Azure with **OpenID Connect (OIDC)**. Azure trusts tokens that
GitHub issues for a named GitHub environment (`dev` or `production`) of this
repository. No Azure password or client secret is stored anywhere.

| Part | What you set up | Where |
| --- | --- | --- |
| 1 | Push access from your machine | Your machine |
| 2 | Tools | Your machine |
| 3 | Subscription prerequisites | Azure, once |
| 4 | Resource group, identity, roles | Azure, per environment |
| 5 | Environment, secrets, variables | GitHub, per environment |
| 6 | First deployment | GitHub Actions |
| 7 | Day-to-day releases | — |

Do parts 4 and 5 for **dev** first. Repeat them for **production** after dev deploys
successfully.

---

## Part 1. Push access from your machine

Git needs a stored GitHub credential. Without one, `git push` hangs waiting for a
sign-in window, or fails with `could not read Username for 'https://github.com'`.

1. Install the GitHub CLI:

   ```powershell
   winget install GitHub.cli
   ```

2. Open a new terminal, then sign in. Choose **GitHub.com**, **HTTPS**, and
   **Login with a web browser**:

   ```bash
   gh auth login
   ```

3. Let Git use that sign-in:

   ```bash
   gh auth setup-git
   ```

**Check:** `git push` from the repository completes without a prompt, and
`gh auth status` shows you as logged in.

---

## Part 2. Tools

| Tool | Install | Check |
| --- | --- | --- |
| Azure CLI | `winget install Microsoft.AzureCLI` | `az version` |
| Bicep | `az bicep install` | `az bicep version` |
| GitHub CLI | Part 1 | `gh --version` |
| OpenSSL (for generating secrets) | Included with Git for Windows; use Git Bash | `openssl version` |

The commands below are bash. Run them in Git Bash.

Sign in to Azure and set the variables the later steps use. Keep this terminal open
until Part 5 is done:

```bash
az login
az account set --subscription "<subscription name or id>"

SUB_ID=$(az account show --query id -o tsv)
TENANT_ID=$(az account show --query tenantId -o tsv)
REPO=wooleverj/subs
```

You need **Owner** (or Contributor plus User Access Administrator) on the
subscription, and permission to create app registrations in Microsoft Entra ID.

---

## Part 3. Subscription prerequisites (once)

The pipeline's identity can only act inside its resource groups, so it can't
register resource providers itself. Register them once:

```bash
for ns in Microsoft.Web Microsoft.Sql Microsoft.KeyVault Microsoft.Network \
          Microsoft.Storage Microsoft.Insights Microsoft.OperationalInsights \
          Microsoft.Consumption; do
  az provider register --namespace "$ns" --wait
done
```

Choose a region. Every resource takes the resource group's location, so the region
must offer **Static Web Apps**, **Flex Consumption** Functions, and **Azure SQL
Database** (the SQL private endpoint must share the VNet's region). Static Web
Apps is limited to `westus2`, `centralus`, `eastus2`, `westeurope`, and
`eastasia`.

Newer subscriptions can also restrict SQL server provisioning by region. Verify
SQL works in the region you pick before committing to it:

```bash
az functionapp list-flexconsumption-locations -o table
az provider show -n Microsoft.Web \
  --query "resourceTypes[?resourceType=='staticSites'].locations | [0]"

# Test SQL in a temporary resource group, then delete the server.
az sql server create -g <temp-rg> -n sqltest-<unique> -l <region> \
  -u testadmin -p '<strong-password>'
```

`centralus` supports the full stack; `westus2` and `eastus2` have blocked new
SQL servers on some subscriptions.

```bash
LOCATION=centralus   # or your choice
```

**Check:** `az provider show -n Microsoft.Web --query registrationState -o tsv`
prints `Registered`.

---

## Part 4. Azure: resource group, identity, roles

Set the environment you're working on:

```bash
# dev
ENV=dev;        RG=subs-dev

# production (after dev works)
# ENV=production; RG=subs-prod
```

### 4.1 Resource group

```bash
az group create -n "$RG" -l "$LOCATION"
```

### 4.2 App registration for GitHub Actions

Create it once; both environments share it.

```bash
APP_ID=$(az ad app list --display-name subs-github-actions --query "[0].appId" -o tsv)
if [ -z "$APP_ID" ]; then
  APP_ID=$(az ad app create --display-name subs-github-actions --query appId -o tsv)
  az ad sp create --id "$APP_ID" > /dev/null
fi
SP_ID=$(az ad sp show --id "$APP_ID" --query id -o tsv)
echo "APP_ID=$APP_ID"
```

### 4.3 Federated credential

This tells Azure to accept GitHub's tokens for this repository's `$ENV`
environment.

The subject format depends on when the repository was created. Repositories
created after 2026-07-15 (or that opted in to immutable subject claims) include
the owner and repository IDs:

```bash
OWNER_ID=$(gh api "repos/$REPO" --jq .owner.id)
REPO_ID=$(gh api "repos/$REPO" --jq .id)
SUBJECT="repo:${REPO%%/*}@${OWNER_ID}/${REPO##*/}@${REPO_ID}:environment:$ENV"
```

Older repositories that have not opted in use `repo:$REPO:environment:$ENV`
instead.

```bash
az ad app federated-credential create --id "$APP_ID" --parameters "{
  \"name\": \"github-env-$ENV\",
  \"issuer\": \"https://token.actions.githubusercontent.com\",
  \"subject\": \"$SUBJECT\",
  \"audiences\": [\"api://AzureADTokenExchange\"]
}"
```

The subject must match the token exactly, including case. For this repository
the `dev` subject is:

```text
repo:wooleverj@24531412/subs@1490753898:environment:dev
```

If authentication fails with `AADSTS700213`, compare the subject in the error
message with the stored credential and update it to match.

### 4.4 Roles on the resource group

The Bicep template creates role assignments for the Function App's managed
identity, so the pipeline needs to grant roles as well as create resources:

```bash
SCOPE=/subscriptions/$SUB_ID/resourceGroups/$RG

az role assignment create --assignee-object-id "$SP_ID" \
  --assignee-principal-type ServicePrincipal --role Contributor --scope "$SCOPE"

az role assignment create --assignee-object-id "$SP_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Role Based Access Control Administrator" --scope "$SCOPE"
```

**Check:**

```bash
az ad app federated-credential list --id "$APP_ID" --query "[].subject" -o tsv
# repo:wooleverj@24531412/subs@1490753898:environment:dev

az role assignment list --assignee "$SP_ID" --scope "$SCOPE" \
  --query "[].roleDefinitionName" -o tsv
# Contributor
# Role Based Access Control Administrator
```

---

## Part 5. GitHub: environment, secrets, variables

### 5.1 Create the environment

dev has no protection:

```bash
gh api -X PUT "repos/$REPO/environments/$ENV" > /dev/null
```

Production waits for approval from you:

```bash
USER_ID=$(gh api users/wooleverj --jq .id)
gh api -X PUT "repos/$REPO/environments/production" --input - <<EOF > /dev/null
{ "reviewers": [ { "type": "User", "id": $USER_ID } ] }
EOF
```

Required reviewers need a public repository or a paid GitHub plan.

### 5.2 Secrets

The generated values are piped straight into GitHub and never printed. Use
different values for dev and production.

```bash
gh secret set AZURE_CLIENT_ID       --env "$ENV" --repo "$REPO" --body "$APP_ID"
gh secret set AZURE_TENANT_ID       --env "$ENV" --repo "$REPO" --body "$TENANT_ID"
gh secret set AZURE_SUBSCRIPTION_ID --env "$ENV" --repo "$REPO" --body "$SUB_ID"

openssl rand -base64 24 | gh secret set SQL_ADMIN_PASSWORD --env "$ENV" --repo "$REPO"
openssl rand -hex 32    | gh secret set MIGRATE_KEY        --env "$ENV" --repo "$REPO"

gh secret set ALERT_EMAIL --env "$ENV" --repo "$REPO" --body "<email for budget alerts>"
```

GitHub never shows a secret again. If you might need SQL admin access in an
emergency, generate the password into a password manager first, then paste it with
`gh secret set SQL_ADMIN_PASSWORD --env "$ENV" --repo "$REPO"`. Pasting at the
prompt keeps it out of shell history.

### 5.3 Variables

```bash
gh variable set AZURE_RESOURCE_GROUP --env "$ENV" --repo "$REPO" --body "$RG"
```

Leave `AZURE_LOCATION` unset. Set it only for an environment that was already
deployed to a region other than its resource group's.

**Check:**

```bash
gh secret list   --env "$ENV" --repo "$REPO"
# ALERT_EMAIL, AZURE_CLIENT_ID, AZURE_SUBSCRIPTION_ID, AZURE_TENANT_ID,
# MIGRATE_KEY, SQL_ADMIN_PASSWORD

gh variable list --env "$ENV" --repo "$REPO"
# AZURE_RESOURCE_GROUP  subs-dev
```

---

## Part 6. First deployment

You can test from a branch before merging. GitHub only lets you run a workflow
manually if it already exists on `main`; `deploy.yml` does.

```bash
gh workflow run deploy.yml --repo "$REPO" --ref <your-branch>
gh run watch --repo "$REPO"
```

Or merge the pull request; the push to `main` starts the same workflow.

Expect:

1. **Build client and API** passes.
2. **Deploy (dev)** signs in to Azure and creates every resource, which takes 10–20
   minutes the first time. It then deploys the API, runs the migrations, and
   deploys the SPA. The run summary shows `deployed subs-<sha> (no prior
   infrastructure deployment)`.
3. **Smoke checks (dev)** pass. The summary shows the dev URL. Open it and create a
   team to confirm the app works.
4. **Deploy (production)** shows **Waiting for review**. If you haven't done Parts 4
   and 5 for production yet, reject it. Otherwise approve it in the run page.

Then repeat Parts 4 and 5 with `ENV=production; RG=subs-prod`, and run the
workflow again.

---

## Part 7. Day-to-day releases

| You want to | Do this |
| --- | --- |
| Release code | Merge to `main`. Dev deploys automatically; approve production in the run. |
| Change infrastructure | Edit files under `infra/` and merge. Each environment detects the change and redeploys its infrastructure. |
| Force an infrastructure redeploy (for example after a portal edit) | `gh workflow run deploy.yml --repo "$REPO" -f deploy_infra=true` |
| Roll back the app | `gh workflow run rollback.yml --repo "$REPO" -f run_id=<good deploy run id> -f environment=dev` (or `production`) |
| Find a run ID | `gh run list --repo "$REPO" --workflow deploy.yml` |

Rollback restores application code only. Database migrations are forward-only;
fix a bad migration with a new, compensating migration. More detail is in
[runbook.md](runbook.md).

---

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `git push` hangs or `could not read Username` | No stored GitHub credential | Part 1 |
| `AADSTS70021` / `AADSTS700213: No matching federated identity record found` | Federated subject doesn't match | Use the exact subject from the error. This repo uses the immutable form `repo:wooleverj@24531412/subs@1490753898:environment:<env>` (4.3) |
| `AuthorizationFailed ... roleAssignments/write` | Pipeline can't create role assignments | Add the RBAC Administrator role (4.4) |
| `MissingSubscriptionRegistration` | Resource provider not registered | Part 3 |
| `LocationNotAvailableForResourceType` | Region lacks Static Web Apps or Flex Consumption | Recreate the resource group in a supported region (Part 3) |
| Name already taken (`subs-web-dev`, `subs-kv-dev`, `subs-api-dev`) | These names are unique across all of Azure | Change `namePrefix`, or set `keyVaultName` for the Key Vault, in `infra/environments/<env>.bicepparam` |
| Key Vault name in use after deleting the resource group | Purge protection keeps a deleted vault's name for 7 days | Wait it out, or change `namePrefix` |
| `resource-group is empty` | `AZURE_RESOURCE_GROUP` not set on the GitHub environment | 5.3 |
| `SQL_ADMIN_PASSWORD and MIGRATE_KEY secrets are required` | Secrets missing on that environment | 5.2 |
| Migration step returns 401 | `MIGRATE_KEY` changed after infrastructure was deployed | Run with `-f deploy_infra=true` so the Function App gets the new key |
| Production never asks for approval | Dev failed, or no reviewers on `production` | Fix dev first; see 5.1 |

---

## Checklist

- [ ] Part 1: `git push` works without a prompt
- [ ] Part 3: resource providers registered, region chosen
- [ ] dev: resource group, federated credential, two roles (Part 4)
- [ ] dev: environment, six secrets, one variable (Part 5)
- [ ] dev: first run deploys and passes smoke checks (Part 6)
- [ ] production: resource group, federated credential, two roles (Part 4)
- [ ] production: environment with reviewer, six secrets, one variable (Part 5)
- [ ] production: approved run deploys and passes smoke checks (Part 6)
