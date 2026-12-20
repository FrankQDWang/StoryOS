#!/usr/bin/env python3
"""Read the installed packages and dump proofs of a personal instance. No result permits deletion."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

RELEASE = re.compile(r"[0-9a-f]{12}")
BACKUP = re.compile(r"storyos-[0-9]{8}T[0-9]{6}\.[0-9]{9}Z\.dump")
IDENTITY = "storage-identity.json"
BINARIES = {"storyos-server", "storyos-storage", "storyos-worker"}
IDENTITY_FIELDS = {
    "catalog_id", "catalog_checksum", "migration_chain_id", "migration_chain_digest",
    "database_schema_identity", "active_schema_version", "public_release", "route_catalog_id",
    "route_catalog_sha256",
}


def entries(directory):
    """The Server also checks empty Web directories. Do not follow links."""
    for path in directory.iterdir():
        yield path
        if stat.S_ISDIR(path.lstat().st_mode):
            yield from entries(path)


def package_digest(directory, proof, contents=None):
    """Bind the identity to the layout and exact bytes. Exclude only the descriptor itself."""
    digest = hashlib.sha256(json.dumps(proof, sort_keys=True).encode())
    for path in sorted(entries(directory) if contents is None else contents):
        mode = path.lstat().st_mode
        name = path.relative_to(directory).as_posix().encode()
        if stat.S_ISDIR(mode):
            digest.update(name + b"/\0")
        elif not stat.S_ISREG(mode):
            raise ValueError("a package must contain only directories and regular files")
        elif path != directory / IDENTITY:
            digest.update(name + b"\0")
            with path.open("rb") as source:
                digest.update(hashlib.file_digest(source, "sha256").digest())
    return digest.hexdigest()


def service_modes(directory, contents):
    """The operator can be root. Require access in each class without assuming group membership."""
    for path in [directory.parent.parent, directory.parent, directory, *contents]:
        mode = path.lstat().st_mode
        if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
            return False
        required = 0o555 if stat.S_ISDIR(mode) or path.name in BINARIES else 0o444
        if mode & required != required:
            return False
    return all((directory / name).is_file() for name in BINARIES)


def package_identity(directory, contents):
    metadata = directory / IDENTITY
    if metadata not in contents:
        return None, "unknown"
    try:
        if not service_modes(directory, contents):
            return None, "stale"
        record = json.loads(metadata.read_bytes())
        manifest = json.loads((directory / "web/manifest.json").read_bytes())
        commit = manifest["source_commit"]
        proof = record["identity"]
        if (not re.fullmatch("[0-9a-f]{40}", commit) or commit[:12] != directory.name
                or not isinstance(proof, dict) or proof.keys() != IDENTITY_FIELDS
                or package_digest(directory, proof, contents) != record["binding"]):
            return None, "stale"
        return proof, "verified"
    except (OSError, ValueError, KeyError, TypeError):
        return None, "stale"


def dump_identity(dump):
    """Read the one COPY row of the activation proof. Do not run SQL or print dump or error text."""
    try:
        with dump.open("rb") as source:
            data = subprocess.check_output(
                ["pg_restore", "--data-only", "-n", "storyos", "-t", "storage_activation_proofs", "--file=-"],
                stdin=source, stderr=subprocess.DEVNULL, timeout=60)
        rows = data.decode().splitlines()
        start, = [i for i, line in enumerate(rows) if line.startswith("COPY storyos.storage_activation_proofs (")]
        header = re.fullmatch(r"COPY storyos\.storage_activation_proofs \(([a-z0-9_, ]+)\) FROM stdin;", rows[start])
        if header is None or rows[start + 2] != r"\.":
            return None
        fields = header[1].split(", ")
        values = dict(zip(fields, rows[start + 1].split("\t"), strict=True))
        if len(fields) != len(values) or values.pop("proof_id") != "release-1" or values.pop("phase") != "active":
            return None
        del values["activated_at"]
        return values if values.keys() == IDENTITY_FIELDS else None
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError):
        return None


def sizes(paths):
    result = {}
    for p in paths:
        info = p.lstat()
        if stat.S_ISREG(info.st_mode):
            result[(info.st_dev, info.st_ino)] = info.st_size
    return result


def inventory(args):
    root = args.root.absolute()
    releases = root / "releases"
    if releases.is_symlink() or args.backups.is_symlink():
        raise OSError
    active = None
    if (root / "current").is_symlink():
        link = root / os.readlink(root / "current")
        if link.parent == releases and RELEASE.fullmatch(link.name):
            active = link.name
    packages = {}
    identities = {}
    release_files = {}
    backup_files = {}
    other_entries = 0
    for directory in sorted(releases.iterdir()):
        is_directory = stat.S_ISDIR(directory.lstat().st_mode)
        paths = list(entries(directory)) if is_directory else [directory]
        counts = sizes(paths)
        release_files.update(counts)
        if not is_directory or not RELEASE.fullmatch(directory.name):
            other_entries += 1
            continue
        identity, state = package_identity(directory, paths)
        if state == "verified":
            identities[directory.name] = identity
        packages[directory.name] = {"status": state, "bytes": sum(counts.values()), "references": []}

    def reference(role, name):
        state = packages[name]["status"] if name in packages else "missing"
        if name in packages:
            packages[name]["references"].append(role)
        return {"release": name, "status": state}

    current = reference("active", active)
    rollback = reference("rollback", args.rollback) if args.rollback else {"release": None, "status": "unspecified"}
    backups = []
    declared = set(args.daily + args.upgrade)
    now = int(time.time())
    for dump in sorted(args.backups.iterdir()):
        entry = dump.lstat()
        if not stat.S_ISREG(entry.st_mode):
            other_entries += 1
            continue
        backup_files.update(sizes([dump]))
        if not dump.match("storyos-*.dump"):
            other_entries += 1
            continue
        declared.discard(dump.name)
        roles = [kind for kind in ["daily", "upgrade"] if dump.name in getattr(args, kind)]
        origin = roles[0] if len(roles) == 1 else "ambiguous" if roles else "unclassified"
        proof = dump_identity(dump)
        candidates = [name for name, identity in identities.items() if proof and identity == proof]
        if not proof:
            match = "unknown"
        elif not candidates:
            match = "unknown" if len(identities) != len(packages) else "missing"
        else:
            match = "compatible"
        selection = "ambiguous" if len(candidates) > 1 else "unique" if candidates else "none"
        for name in candidates:
            role = origin if len(roles) == 1 else "conflicting_backup" if roles else "unclassified_backup"
            packages[name]["references"].append(role)
        age = now - int(entry.st_mtime)
        backups.append({"dump": dump.name if BACKUP.fullmatch(dump.name) else None, "origin": origin,
                        "bytes": entry.st_size, "age_seconds": age, "older_than_48h": age > 172800,
                        "match": match, "selection": selection, "releases": candidates})
    for package in packages.values():
        package["references"] = sorted(set(package["references"]))
    return {"active": current, "rollback": rollback, "releases": packages, "backups": backups,
            "unclassified_entries": other_entries, "release_bytes": sum(release_files.values()),
            "backup_bytes": sum(backup_files.values()), "unique_bytes": sum((release_files | backup_files).values()),
            "host_journal": "excluded", "missing_dump_references": sorted(declared)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("/opt/storyos"))
    parser.add_argument("--backups", type=Path, default=Path("/var/backups/storyos"))
    parser.add_argument("--rollback", help="the 12-character release ID from the last verified switch")
    for role in ["daily", "upgrade"]:
        parser.add_argument("--" + role, action="append", default=[], metavar="DUMP",
                            help="a dump name from the record of that run, repeat for each dump")
    args = parser.parse_args()
    if args.rollback is not None and not RELEASE.fullmatch(args.rollback):
        parser.error("invalid rollback release")
    if any(not BACKUP.fullmatch(name) for name in args.daily + args.upgrade):
        parser.error("invalid dump name")
    try:
        result = inventory(args)
    except OSError:
        sys.exit("The inventory is incomplete. Check the release and backup directories.")
    print(json.dumps(result, indent=2))
    if (result["active"]["status"] != "verified" or not result["backups"] or result["missing_dump_references"]
            or (args.rollback and result["rollback"]["status"] != "verified")
            or any(b["match"] != "compatible" or b["origin"] == "ambiguous" for b in result["backups"])):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
