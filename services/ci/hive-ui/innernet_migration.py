import base64
import os
import subprocess
import time
import uuid

import backend


TARGETS = {
    "tron": ("10.77.0.8", "10.20.3.8", "x86_64-linux"),
    "lama": ("10.77.0.9", "10.20.3.9", "aarch64-linux"),
}
BUILDER_FIELDS = ("name", "address", "user", "jobs", "speed", "features",
                  "enabled", "host_key", "systems")
BUILDERS = "/api/v1/builders"


def builders():
    for attempt in range(20):
        try:
            return {machine["name"]: machine for machine in backend.api("GET", BUILDERS)}
        except OSError:
            if attempt == 19:
                raise
            time.sleep(1)


def test_build(machine, system):
    key = os.path.join(os.environ["CREDENTIALS_DIRECTORY"], "builder-key")
    host_key = base64.b64encode(machine["host_key"].encode()).decode()
    remote = (f"ssh-ng://{machine['user']}@{machine['address']} "
              f"{system} {key} 1 1 - - {host_key}")
    expr = (f'derivation {{ name = "ci-innernet-{uuid.uuid4().hex}"; system = "{system}"; '
            'builder = "/bin/sh"; args = [ "-c" "printf ok > $out" ]; }')
    subprocess.run(["nix", "build", "--no-link", "--max-jobs", "0", "--builders", remote,
                    "--expr", expr], check=True, timeout=120)
    print(f"{machine['name']}: {system} test build passed at {machine['address']}", flush=True)


def migrate():
    current = builders()
    changes = []
    for name, (old, new, system) in TARGETS.items():
        original = {key: current[name][key] for key in BUILDER_FIELDS}
        if original["address"] not in (old, new) or not original["host_key"]:
            raise RuntimeError(f"{name}: unexpected address or missing pinned host key")
        updated = {**original, "address": new}
        test_build(updated, system)
        if original != updated:
            changes.append((original, updated))

    applied = []
    with backend.session("ci-innernet-migration") as headers:
        try:
            for original, updated in changes:
                backend.request("POST", BUILDERS, updated, headers=headers)
                applied.append(original)
                name = updated["name"]
                result, _ = backend.request("POST", f"{BUILDERS}/{name}/check", headers=headers)
                if not result.get("reachable"):
                    raise RuntimeError(f"{name}: Muros could not connect at {updated['address']}")
                print(f"{name}: Muros is using {updated['address']}", flush=True)
        except (OSError, RuntimeError):
            for original in reversed(applied):
                backend.request("POST", BUILDERS, original, headers=headers)
            raise


if __name__ == "__main__":
    migrate()
