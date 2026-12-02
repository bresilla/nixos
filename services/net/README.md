# Innernet on Gate

The `innernet` container on Gate coordinates `skynet0`. Its existing peers, groups and addresses live in the coordinator's SQLite database. Its administration page is available over the overlay at `https://net.bresilla.com/` and uses Hive's OIDC provider and certificate authority.

| Purpose | Endpoint |
|---|---|
| Coordinator | `gate.bresilla.com:42793/udp`, overlay `10.20.0.1` |
| Hive peer | `ddns.bresilla.net:42795/udp`, overlay `10.20.1.1` |
| Core peer | `10.20.2.1` |
| Builders | Tron `10.20.3.8`, Lama `10.20.3.9` |

Core, Hive, Tron and Lama connect to Gate through `skynet0`. Innernet exchanges peer endpoints at runtime so the machines can connect directly. Hive fetches the coordinator's encrypted backups over `skynet0`. The separate CI tunnel `cicd0` currently uses `ddns.bresilla.net:51821` from `shared/ci-builder/hive.nix`.

## Joining a peer

1. Sign in to the administration page, select **New peer**, choose a group and download the invitation.
2. On the peer, run `sudo innernet install --default-name --no-write-hosts <invitation.toml>`, then `sudo systemctl start innernet-skynet0`.
3. Keep the identity in gopass under `services/<host>/innernet/skynet0`. Hive's peer uses `services/hive/innernet/skynet0/peer`. The fleet unit exports the encrypted configuration at `/var/lib/innernet-gopass/skynet0.age`.

The same administration commands run inside Gate's container, for example `sudo nixos-container run innernet -- innernet-server add-peer skynet0`.

## Backup and recovery

Gate encrypts the server configuration and a SQLite dump to the two gopass recipients. Hive mirrors the ciphertext hourly to Nest's `net/config/skynet0` and `net/data/skynet0`. Run `bash services/net/to-gopass.sh` from Core to save the current pair at `services/gate/innernet/skynet0/{server,db}`.

On a replacement Gate, stop the old coordinator before starting the replacement with the same identity. With the new container stopped, restore the server configuration under `/etc/innernet-server/skynet0.conf` and import the SQL dump into `/var/lib/innernet-server/skynet0.db` within its root at `/var/lib/nixos-containers/innernet`. Restore the OAuth proxy environment to `/var/lib/oidc/proxy.env`. Keep all three files root-owned with mode 0600. The host checks for the server configuration and database before starting the container. A standby deployment can hold startup by creating `/var/lib/innernet-gate/hold`.
