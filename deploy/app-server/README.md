# Application Server Deployment

This directory is the server-side half of the minimal CD flow. It deploys an immutable API image and switches the React static files through an atomic symbolic-link update. Database migrations are deliberately excluded.

## One-time server setup

Install Docker Engine with the Compose plugin, Nginx and `curl`. Create an unprivileged deployment user that can run Docker, then create the deployment root:

```bash
export DEPLOY_ROOT=/srv/second-hand-market
install -d -m 0750 "$DEPLOY_ROOT"/{deploy,shared,data/runtime,data/videos,incoming,frontend/releases}
```

Copy `backend/configs/.env.production.mysql.example` to `$DEPLOY_ROOT/shared/api.env`, replace every placeholder, and give it mode `0600`. The API account must not have migration privileges. Keep `AUTO_MIGRATE=false` and `SEED_DEFAULTS=false`.

Install the Nginx template after replacing `__DEPLOY_ROOT__` with the actual root, then validate and reload it:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

The Nginx host configuration must proxy both `/api/v1/` and `/uploads/` to the API. Do not expose the upload volume as an Nginx `alias`.

## GitHub Environment configuration

Limit both GitHub environments to the main branch. Keep required reviewers on production. Each environment needs five variables prefixed with `STAGING_` or `PRODUCTION_` as appropriate.

| Suffix | Value |
| --- | --- |
| `OIDC_PROVIDER_ARN` | GitHub OIDC provider in Alibaba Cloud RAM |
| `ROLE_ARN` | Role restricted to the repository and the exact environment subject |
| `OSS_BUCKET` | Private bucket in Chengdu |
| `INSTANCE_ID` | Target furniture ECS instance |
| `COMMAND_ID` | Saved, parameterless Cloud Assistant command for this environment |

Limit each publisher to writing `furniture/<environment>/*` and invoking and reading its own command on the target instance. The ECS instance role reads both prefixes. Each command runs as `yu` and invokes its own absolute `bin/deploy-from-oss` path with no arguments.

Install `deploy/oss/deploy_from_oss.py` as an independent executable at that path in each existing furniture CD root. Put the bucket name in `bin/oss-bucket` and install `alibabacloud-oss-v2==1.4.2` with pip's `--target` set to `bin/oss-sdk-1.4.2`. Install the trusted Compose, Nginx and activation files under `deploy/` on the host. The entry point verifies paths, mounts, ports, network and database settings before activation. Update these host files separately when their code changes.

## Release and rollback

Successful main push CI builds the API and Web bundle once. The staging job sends the bundle through OSS and saves a receipt after verifying Cloud Assistant's response. To publish, manually run Deploy from main with the full commit SHA and approve the production job. The workflow requires a successful staging job and its matching unexpired frontend archive and receipt. It verifies the archive hash and deploys the exact GHCR image digest. Both artifacts are retained for 30 days.

Before stopping legacy services, replacing the API, or switching the frontend, the candidate image runs `/srv/check-transaction-tables` with its configured database credentials. For MySQL it verifies that the tables involved in stock, orders, intents, product images, audit and idempotency are visible as InnoDB. It also checks `merchant_accounts` and `auth_sessions` for merchant sign-in and session revocation, `merchant_audit_logs` for password resets and status changes, and `merchants` and `categories` for category creation and renaming. A failed check stops activation and reports the missing or incompatible tables. SQLite deployments skip the engine check.

OSS deployments check API health and database readiness before switching the frontend link and starting Web. A failed update restores the running API's image ID and frontend link, then recreates Web after the API. A first handover runs the legacy Compose file without the CD project name and restarts only the original API/Web containers on failure; it never builds legacy images or restarts MySQL. Failed containers left in `Created` state do not count as a previous release. A per-directory lock prevents concurrent activation.

On Linux with Docker Compose, `python3 deploy/app-server/tests/handover_test.py` rehearses failed first handover, retry, managed-release rollback, and repeated deployment using temporary directories and isolated containers. CI runs this alongside the image build.

To roll back a successful release, promote an earlier verified SHA while its artifacts remain available. Review migrations separately before any release; schema rollback is not part of this workflow.
