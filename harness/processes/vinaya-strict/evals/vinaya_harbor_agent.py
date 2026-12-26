"""The `vinaya` Harbor installed agent: a layer-G trial of the Vinaya roles.

Harbor (version 0.24.0) runs it on a task folder the converter
`harbor-tasks.ts` writes, with this directory on the Python path:

    PYTHONPATH=harness/processes/vinaya-strict/evals harbor run \\
        --path <out>/<suite> --agent vinaya_harbor_agent:VinayaAgent \\
        --ak archive=<vinaya.tar> [--ak adapter=claude-code|codex] \\
        [--ak backend=standalone|engine] --model <exact model id>

The task image already holds the Vinaya CLI at /opt/vinaya with its workspace
dependencies, installed at image build from the archive the converter wrote
with its `--archive` flag, and the digest of that archive; Claude Code, Codex, Bun and
Node are in the image too, `claude` linked in /opt/claude/bin. The image ends
as its non-root user `tester`, which owns /app, /case and /logs and reads
/opt/vinaya through a group that `claude` and `codex` drop as they start:
the run, which Harbor executes as the image's user, works as `tester` with its
home at /home/tester. `install` uploads this agent's archive and refuses
unless its SHA-256 equals the digest the image recorded, so the run uses the
CLI it was given. With adapter=codex it also stages the subscription login
through stdin in the container's tester-owned Codex home. `run` runs
`harbor-trial.ts` on the task's case in container mode, on the requested
backend (`standalone` by default, or `engine`), which runs the Vinaya role and
writes the agent part of the Vinaya trial record, the run's usage and the
role's agent stream to the agent log directory, where the task's verifier and
this agent read them. The trial's time limit is `VINAYA_TRIAL_TIMEOUT_SEC`
from the task environment, the task's agent limit less a margin, so the trial
stops its role and records what it left before Harbor cancels the run.

The Claude login is the subscription token alone: `CLAUDE_CODE_OAUTH_TOKEN` and
`CLAUDE_FORCE_OAUTH`, read from the environment of the `harbor run` process,
never from an agent-env flag, whose values Harbor writes into the job's
configuration. Codex reads CODEX_ACCESS_TOKEN from that same process environment
only during install, never from an agent-env flag. The run receives CODEX_HOME
alone, with no access-token variable. No API key is read or forwarded.
"""

from __future__ import annotations

import json
import os
import shlex
import tempfile
import uuid
from pathlib import Path, PurePosixPath
from typing import Any

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

VINAYA_HOME = PurePosixPath("/opt/vinaya")
ARCHIVE_IN_CONTAINER = PurePosixPath("/tmp/vinaya.tar")
# Written by the task image's build, which installed the archive; see harbor-tasks.ts.
ARCHIVE_DIGEST_FILE = PurePosixPath("/harbor/vinaya-archive.sha256")
CASE_FILE = PurePosixPath("/case/case.json")
CASE_TREE = PurePosixPath("/app")
# The home of the image's non-root user, which the run works as; see harbor-tasks.ts.
AGENT_HOME = PurePosixPath("/home/tester")
CODEX_HOME = AGENT_HOME / ".codex"
# The tool bridge's self-contained copy the image built, which the agent's CLI can read; see harbor-tasks.ts.
BRIDGE_COPY = PurePosixPath("/opt/agent-tools/dev-tools-bridge.js")
TRIAL_ENTRY = "harness/processes/vinaya-strict/evals/harbor-trial.ts"
RECORD_FILE = "vinaya-trial-record.json"
USAGE_FILE = "vinaya-usage.json"
# The role's agent stream, which the trial appends one line as each arrives; see STREAM_FILE in harbor-trial.ts.
STREAM_FILE = "vinaya-trial.txt"
# What the trial itself prints: its refusals, failures and time-limit notice.
OUTPUT_FILE = "vinaya-trial-output.txt"
# The task environment variable holding the trial's time limit in seconds, the
# task's agent limit less a margin; see TRIAL_TIMEOUT_SEC in harbor-tasks.ts.
# Harbor hands an installed agent no timeout, so the run command reads it in
# the container; this process never has it.
TRIAL_TIMEOUT_ENV = "VINAYA_TRIAL_TIMEOUT_SEC"
# The backends `harbor-trial.ts` runs a role step on; see HARBOR_TRIAL_BACKENDS there.
BACKENDS = ("standalone", "engine")

# The only variables forwarded to the run for its login.
SUBSCRIPTION_ENV = ("CLAUDE_FORCE_OAUTH", "CLAUDE_CODE_OAUTH_TOKEN")
LOGIN_ENV = (*SUBSCRIPTION_ENV, "CODEX_ACCESS_TOKEN")


def codex_login_command(token_path: PurePosixPath, codex_home: PurePosixPath) -> str:
    """Only stdin carries the token to Codex; never argv, env or captured output."""
    home = shlex.quote(codex_home.as_posix())
    token = shlex.quote(token_path.as_posix())
    return (
        f"umask 077 && mkdir -p {home} && chmod 600 {token} && "
        f"env -i PATH=\"$PATH\" HOME={shlex.quote(AGENT_HOME.as_posix())} CODEX_HOME={home} "
        f"codex login --with-access-token < {token} > /dev/null 2>&1"
    )


def install_command(
    archive_path: PurePosixPath = ARCHIVE_IN_CONTAINER, digest_path: PurePosixPath = ARCHIVE_DIGEST_FILE
) -> str:
    """The install step: checks the uploaded archive against the one the image installed; no network."""
    archive = shlex.quote(archive_path.as_posix())
    recorded = shlex.quote(digest_path.as_posix())
    missing = shlex.quote(
        f"the task image holds no Vinaya CLI ({digest_path} is missing): "
        "convert the tasks with harbor-tasks.ts --archive <file.tar> and pass the same archive"
    )
    differs = shlex.quote(
        "the Vinaya CLI archive differs from the one the task image installed: "
        "pass the archive harbor-tasks.ts --archive wrote for these tasks"
    )
    return (
        f"if [ ! -s {recorded} ]; then echo {missing} >&2; exit 1; fi && "
        f"if [ \"$(sha256sum {archive} | awk '{{print $1}}')\" != \"$(cat {recorded})\" ]; "
        f"then echo {differs} >&2; exit 1; fi && "
        f"rm -f {archive} && claude --version"
    )


class VinayaAgent(BaseInstalledAgent):
    """Runs one Vinaya role on the task's case through `harbor-trial.ts`."""

    _adapter = "claude-code"
    _backend = "standalone"
    _codex_login_staged = False

    def __init__(
        self, logs_dir: Path, *args: Any, archive: str | None = None,
        adapter: str = "claude-code", backend: str = "standalone", **kwargs: Any
    ):
        super().__init__(logs_dir, *args, **kwargs)
        if adapter not in ("claude-code", "codex"):
            raise ValueError(f"adapter {adapter} is not one of claude-code, codex")
        if backend not in BACKENDS:
            raise ValueError(f"backend {backend} is not one of {', '.join(BACKENDS)}")
        self._adapter = adapter
        self._backend = backend
        if not archive:
            raise ValueError("the vinaya agent needs the Vinaya CLI archive: --ak archive=<path to vinaya.tar>")
        self._archive = Path(archive).expanduser().resolve()
        if not self._archive.is_file():
            raise FileNotFoundError(f"the Vinaya CLI archive is not a file: {self._archive}")
        for name in self.extra_env:
            if name.endswith("API_KEY"):
                raise ValueError("API-key variables are not supported: subscription login only")
        for name in LOGIN_ENV:
            if name in self.extra_env:
                raise ValueError(
                    f"{name} is read from the environment of the harbor run process; "
                    "an agent-env flag would write it into the job's configuration"
                )

    @staticmethod
    def name() -> str:
        return "vinaya"

    async def install(self, environment: BaseEnvironment) -> None:
        # Refuse before touching the container when the operator has no login.
        token = self._codex_access_token() if self._adapter == "codex" else None
        await environment.upload_file(self._archive, ARCHIVE_IN_CONTAINER.as_posix())
        await self.exec_as_root(environment, command=install_command())
        if token is not None:
            # Harbor's exec API has no stdin argument. Upload into a root-only
            # directory, redirect the file to login's stdin, then remove it.
            remote_dir = PurePosixPath(f"/tmp/vinaya-codex-login-{uuid.uuid4().hex}")
            remote_token = remote_dir / "token"
            directory = shlex.quote(remote_dir.as_posix())
            await self.exec_as_root(environment, command=f"umask 077 && mkdir -m 700 {directory}")
            try:
                with tempfile.TemporaryDirectory(prefix="vinaya-codex-login-") as local_dir:
                    local_token = Path(local_dir) / "token"
                    local_token.touch(mode=0o600)
                    local_token.write_text(token)
                    await environment.upload_file(local_token, remote_token.as_posix())
                await self.exec_as_root(
                    environment, command=codex_login_command(remote_token, CODEX_HOME), timeout_sec=45
                )
                await self.exec_as_root(
                    environment,
                    command=f"chown -R tester:tester {shlex.quote(CODEX_HOME.as_posix())}",
                )
            finally:
                await self.exec_as_root(environment, command=f"rm -rf {directory}")
            self._codex_login_staged = True

    def _codex_access_token(self) -> str:
        token = os.environ.get("CODEX_ACCESS_TOKEN", "").strip()
        if not token:
            raise RuntimeError(
                "no Codex subscription login: CODEX_ACCESS_TOKEN is not set in the environment "
                "of the harbor run process; sign in with `codex login` on the host and export "
                "its subscription access token using resolveCodexAccessToken"
            )
        return token

    def _subscription_env(self) -> dict[str, str]:
        """The run's login, from the environment of the harbor run process only."""
        token = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "").strip()
        if not token:
            raise RuntimeError(
                "CLAUDE_CODE_OAUTH_TOKEN is not set in the environment of the harbor run process; "
                "`claude setup-token` prints one for the subscription"
            )
        env = {"CLAUDE_CODE_OAUTH_TOKEN": token}
        force = os.environ.get("CLAUDE_FORCE_OAUTH", "").strip()
        if force:
            env["CLAUDE_FORCE_OAUTH"] = force
        return env

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        # The task statement reaches the role through the case file's rendered
        # process input; the instruction Harbor passes is the same statement.
        if not self.model_name:
            raise ValueError("the vinaya agent needs the exact model id: --model <model id>")
        logs = self.environment_logs_dir.as_posix()
        command = " ".join(
            [
                f"cd {shlex.quote(VINAYA_HOME.as_posix())} &&",
                # Bun keeps the compiled text of large sources under the user's home, which the agent reads.
                "BUN_RUNTIME_TRANSPILER_CACHE_PATH=0",
                "bun",
                TRIAL_ENTRY,
                "--case",
                shlex.quote(CASE_FILE.as_posix()),
                "--tree",
                shlex.quote(CASE_TREE.as_posix()),
                "--record",
                shlex.quote(f"{logs}/{RECORD_FILE}"),
                "--usage",
                shlex.quote(f"{logs}/{USAGE_FILE}"),
                f"--backend {self._backend} --adapter {self._adapter}",
                "--model",
                shlex.quote(self.model_name),
                # Expanded by the container's shell from the task environment.
                f'--timeout-sec "${TRIAL_TIMEOUT_ENV}"',
                "--stream",
                shlex.quote(f"{logs}/{STREAM_FILE}"),
                "--bridge",
                shlex.quote(BRIDGE_COPY.as_posix()),
                f"2>&1 | tee {shlex.quote(f'{logs}/{OUTPUT_FILE}')}",
            ]
        )
        if self._adapter == "codex":
            if not self._codex_login_staged:
                raise RuntimeError("no Codex subscription login staged: the install step must log in first")
            env = {"CODEX_HOME": CODEX_HOME.as_posix(), "HOME": AGENT_HOME.as_posix()}
        else:
            env = {
                **self._subscription_env(),
                "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
                "HOME": AGENT_HOME.as_posix(),
            }
        await self.exec_as_agent(environment, command=f"mkdir -p {shlex.quote(logs)} && {command}", env=env)

    def populate_context_post_run(self, context: AgentContext) -> None:
        """Harbor's token and cost figures, from the Vinaya run's usage file."""
        path = self.logs_dir / USAGE_FILE
        if not path.is_file():
            return
        usage = json.loads(path.read_text())
        context.n_input_tokens = int(usage.get("inputTokens", 0))
        # The run's usage counts cache reads and cache creations apart from its uncached input.
        context.n_cache_tokens = int(usage.get("cacheReadTokens", 0)) + int(usage.get("cacheCreationTokens", 0))
        context.n_output_tokens = int(usage.get("outputTokens", 0))
        context.cost_usd = float(usage.get("estimatedCostUsd", 0))
