# The deploy's own scripts

The deploy jobs of `.github/workflows/build-and-deploy.yml` run these. They are
written for a public log: a log line, and an artifact, is open to anyone.

- `mask.mjs` hides the host, user, password and database name inside each URL
  secret. GitHub hides only a whole value.
- `backup.mjs` dumps the database, encrypts the dump and stores it in an S3
  bucket, then reads its size back. The migration is the next step, so it runs
  only after that.
- `migrate.mjs` runs the pending migrations and prints their names. A failed
  one's output can quote rows, so it goes to the same bucket, encrypted.

## Settings

Secrets of the repository's `production` environment, which only `main` may use:

- `PROD_DATABASE_URL`, `PROD_PAYLOAD_SECRET`, `TS_OAUTH_CLIENT_ID`,
  `TS_OAUTH_SECRET`, `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`,
  `DOKPLOY_WEBHOOK_CMS`, `DOKPLOY_WEBHOOK_SITE`.
- `SITE_URL`: the live origin, `https://` and the domain.
- `BACKUP_AGE_RECIPIENT`: the public half of an [age](https://age-encryption.org)
  key. The private half never goes to GitHub.
- `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`,
  `BACKUP_S3_SECRET_ACCESS_KEY`: a bucket for these files alone, and a login that
  reaches no other. Give the bucket a lock rule of 7 days, so a leaked login
  can't delete or replace a backup, and a lifecycle rule that deletes after 7.

## Restoring

With the private key in `key.txt` and the file from the bucket, into an empty
database:

```bash
age --decrypt --identity key.txt dump.sql.age | psql "$RESTORE_DATABASE_URL"
```

`age --decrypt` reads a failed migration's output the same way.
