# Secrets kept for a new server

Each service lists the secrets only its server holds in `bresilla.server.keep`
(its `host.nix`); `default.nix` here adds the machine's SSH host keys. Daily and at
boot, every set that changed is packed, encrypted to the YubiKeys
(`bresilla.server.recipients`, the same as gopass) and left in
`/var/lib/server-keep/<set>.age`. Into gopass, from the laptop:

```sh
bash services/keep/to-gopass.sh hive
```

which commits them as `services/hive/keep/<set>`. Databases are not here: they go to
nest nightly with each service's own backup.

| Set | Holds |
|---|---|
| `ssh` | the server's SSH host keys |
| `acme` | Cloudflare DNS-01 API token for Let's Encrypt certificate issuance |
| `bank` | Bank's signing secret (`bank.env`) and pins API token (`cache-ui.env`) |
| `logins` | every site's OIDC secret and Gate's signing/admin secrets |
| `cast` | Cast's bank/pin tokens and token secret |
| `veco` | Veco's host/mirror SSH keys, Radicle node identity, and JSON metadata |
| `silo` | Silo's signing key and S3 KEK |
| `warp` | Warp's runtime secrets (`server.env`) |

The CA's secrets are in gopass already (`pki/bresilla`). Removed sets are pruned
automatically from `/var/lib/server-keep` on the next `server-keep` run.

## Restoring on a new server

Before its services first start, as root, each set straight back where it was:

```sh
gopass show -o services/hive/keep/<set> | base64 -d | sudo tar -C / -xpf - --numeric-owner
```

Then start the services and restore their databases from nest (`/mnt/nest/<share>/data`).
