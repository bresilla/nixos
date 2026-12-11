# hive (Minisforum HM90)

Container host: the OS on the NVMe, container state on two SATA SSDs. It runs
`veco`, `bank`, `cast`, `gate`, `silo`, `warp`, `cert`, `info`, and dump's hub,
all served only over the NetBird overlay. nest only stores their data; its side
is in [../nest](../nest/README.md). The services themselves live in
[../../services](../../services); `default.nix` enables the ones hive hosts.

## Disks

`storage.nix`: the 850 EVO and 860 EVO as one mdadm RAID1, LVM group `data`,
btrfs, mounted at `/var/lib/nixos-containers`, where every NixOS container
keeps its root.

## Network

A direct cable joins hive (`10.99.0.1`, `hive.link`) and nest (`10.99.0.2`,
`nest.link`); the NFS shares use it. The profiles are bound to each
port's MAC address in the devices' `default.nix`.

## Services

Every web service on hive is reached only over NetBird (`services/overlay.nix`,
`overlay-https` on port 443) with TLS certificates from `cert.bresilla.com`:

| Container | IP | Domain | Role |
| --- | --- | --- | --- |
| `veco` | `10.231.0.2` | `veco.bresilla.com` | Git forge, Radicle node, SSH mirroring (port 2222 on NetBird) |
| `bank` | `10.231.1.2` | `bank.bresilla.com` | Binary cache & pins API (direct NetBird on `:8080`, `cache.bresilla.com` alias) |
| `cast` | `10.231.2.2` | `cast.bresilla.com` | CI builder & queue manager |
| `gate` | `10.231.3.2` | `gate.bresilla.com` | Identity provider, embedded Kanidm, OIDC & PQ JWS (`sudo gate-enroll <name>`) |
| `silo` | `10.231.4.2` | `silo.bresilla.com` | S3 object storage & web UI (direct NetBird on `:9000`) |
| `warp` | `10.231.5.2` | `warp.bresilla.com` | Warp control plane & web UI |
| `cert` | `10.231.6.2` | `cert.bresilla.com` | Internal `step-ca` ACME PKI on `:8443` |
| `info` | `10.231.8.2` | `info.bresilla.com` | Hive/nest health, telemetry & dump targets |

Machines resolve these via `shared/system/hosts.nix`. Veco SSH listens on
hive's NetBird address port 2222 (`shared/system/remote.nix`).

## PKI (`cert`)

`services/cert/host.nix` runs `step-ca` at `cert.bresilla.com:8443`, reached
only over NetBird. It signs only names under `bresilla.com` via ACME TLS-ALPN.
The root key lives on the YubiKeys (PIV slot 9c) and in gopass (`pki/bresilla/root-key`);
hive holds only the intermediate key and password in `/var/lib/step-ca-secrets`.
`services/cert/make-root.sh` and `services/cert/reissue-intermediate.sh` manage
ceremonies. Every machine trusts the root through `shared/system/pki.nix`.

## Backups & Secrets (`keep`, `dump`)

- **dump** (`shared/services/dump/`): the hub on `10.99.0.1:9103` keeps the target list
  that `info.bresilla.com` edits; nest's manager reads it and pushes nightly.
- **keep** (`services/keep/`): every service secret, encrypted to the YubiKeys, into
  `/var/lib/server-keep` and each share's `config/`; `to-gopass.sh` syncs them into gopass.
- **git-mirror-agent** (`services/veco/mirror/agent.nix`): TPM-backed ECDSA P-256 SSH
  agent (`/run/git-mirror-agent`) shared read-only with the `veco` container.
- **hive-check**: `sudo hive-check` inspects container isolation, store paths,
  Radicle peering, and the TPM mirror agent.
