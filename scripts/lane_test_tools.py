"""The common parts of the tests of scripts/check-lanes.py: check-lanes-tests.py and check-second-runs-tests.py.

CHECK_LANES_SCRIPT gives another runner to test, for example the runner of an earlier commit.
"""

import contextlib
import importlib.util
import io
import os
from pathlib import Path
import signal
import subprocess
import time

ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
RUNNER = os.environ.get("CHECK_LANES_SCRIPT", str(ROOT / "scripts/check-lanes.py"))


def load(path):
    spec = importlib.util.spec_from_file_location(Path(path).stem.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def wait_for(path):
    """A shell loop that waits for the file. The time limit of a lane is its only limit, because the start of a
    process can take more than one minute on a busy machine."""
    return f"while [ ! -e {path} ]; do sleep 0.1; done"


def runner_module():
    """Load the runner as a module, for the tests of its functions."""
    return load(RUNNER)


def run_lanes(module, lanes, root=ROOT, final_checks=()):
    """Run the lanes in this process. Return the exit code, the output, and the time of the run."""
    handlers = {number: signal.getsignal(number) for number in module.STOP_SIGNALS}
    output, began = io.StringIO(), time.monotonic()
    try:
        with contextlib.redirect_stdout(output):
            code = module.run(root, lanes, list(final_checks))
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
    return code, output.getvalue(), time.monotonic() - began
