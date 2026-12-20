"""Check the inventory with the real package and the synthetic backup of the restore drill."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

from release_inventory import IDENTITY, package_digest


work, package, dump = sys.argv[1:]
root = Path(work)
backups, releases = root / "backups", root / "releases"
release = json.loads((Path(package) / "web/manifest.json").read_text())["source_commit"][:12]
releases.mkdir()
(root / "current").symlink_to(Path("releases") / release)
command = [sys.executable, str(Path(__file__).with_name("release_inventory.py")),
           "--root", root, "--backups", backups, "--daily", dump]


def inventory(expected_exit, *arguments):
    result = subprocess.run([*command, *arguments], capture_output=True, text=True, check=False)
    assert result.returncode == expected_exit and not result.stderr
    assert "private-canary" not in result.stdout
    return json.loads(result.stdout)


missing = inventory(1)
assert missing["active"] == {"release": release, "status": "missing"}
assert missing["backups"][0]["match"] == "missing"

# A second copy of the same synthetic data represents an older dump of an upgrade.
upgrade = "storyos-20000101T000000.000000000Z.dump"
shutil.copyfile(backups / dump, backups / upgrade)
earlier = time.time() - 3 * 86400
os.utime(backups / upgrade, (earlier, earlier))
installed = releases / release
shutil.copytree(package, installed)
report = inventory(0, "--upgrade", upgrade)
assert report["releases"][release]["references"] == ["active", "daily", "upgrade"]
assert all(row["match"] == "compatible" and row["releases"] == [release] for row in report["backups"])
assert {row["origin"]: row["older_than_48h"] for row in report["backups"]} == {"upgrade": True, "daily": False}
assert report["unique_bytes"] == report["releases"][release]["bytes"] + 2 * (backups / dump).stat().st_size
assert report["host_journal"] == "excluded"
conflict = inventory(1, "--upgrade", dump)
assert any(b["dump"] == dump and b["origin"] == "ambiguous" for b in conflict["backups"])

# A second inventory fixture shares the large files. Only the real package starts a service.
other = "0" * 12
second = releases / other
shutil.copytree(installed, second, copy_function=os.link)
assert inventory(1, "--rollback", other)["rollback"]["status"] == "stale"
(second / IDENTITY).unlink()
legacy = inventory(1, "--rollback", other)
assert legacy["rollback"]["status"] == "unknown"
assert legacy["releases"][other]["references"] == ["rollback"]
manifest = second / "web/manifest.json"
manifest.unlink()
manifest.write_text(json.dumps({"source_commit": other + "0" * 28}))
proof = json.loads((installed / IDENTITY).read_bytes())["identity"]
binding = package_digest(second, proof)
(second / IDENTITY).write_text(json.dumps({"identity": proof, "binding": binding}))
ambiguous = inventory(1)
assert all(row["match"] == "ambiguous" and len(row["releases"]) == 2 for row in ambiguous["backups"])
assert ambiguous["unique_bytes"] == report["unique_bytes"] + manifest.stat().st_size + (second / IDENTITY).stat().st_size
assert ambiguous["backups"][0]["origin"] == "unclassified"
assert ambiguous["active"]["release"] == release

(second / "storyos-server").unlink()
(second / "storyos-server").write_bytes(b"changed executable")
(second / "storyos-server").chmod(0o755)
assert inventory(1, "--rollback", other)["rollback"]["status"] == "stale"
assert inventory(1, "--rollback", "1" * 12)["rollback"]["status"] == "missing"
assert inventory(0)["releases"][other]["references"] == ["unclassified"]
(backups / "storyos-private-canary.dump").write_text("private-canary")
assert any(row["match"] == "unknown" for row in inventory(1)["backups"])
assert inventory(1, "--daily", "storyos-20000101T000001.000000000Z.dump")["missing_dump_references"]
print(next(row["releases"][0] for row in report["backups"] if row["dump"] == dump))
