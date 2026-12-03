#!/usr/bin/env python3
"""Text check of the connection-reuse rules in crates/storyos-adapter-postgres/AGENTS.md."""

import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "crates/storyos-adapter-postgres/src"
# `connection_pool::open` is the one connect path of production code (ADR 0104 section 5).
CONNECT_OWNER = "connection_pool.rs"
# The statement cache wraps the driver client, so each other file uses the cached types. The owner
# may name the driver types and forward `batch_execute`; each other rule applies to it.
STATEMENT_CACHE_OWNER = "statement_cache.rs"
BATCH_EXECUTE_FORWARD = """    pub(crate) async fn batch_execute(&self, text: &str) -> Result<(), Error> {
        #[cfg(test)]
        let _answer = waits::sent();
        self.connection.batch_execute(text).await
    }"""
DRIVER_CLIENT = re.compile(
    r"\btokio_postgres::(?:\{[^}]*\b(Client|Transaction|GenericClient)\b|(Client|Transaction|GenericClient)\b)"
)
# The Storage Activation runs on its own admin connection, so the transaction-control rules do not apply to it.
MAINTENANCE_OWNER = "storage_activation.rs"
OPEN_CALLERS = {"storage_activation_proof.rs", MAINTENANCE_OWNER}
# A production connection names its TLS connector, so each of these words outside the owners is a second connect path.
CONNECT_WORDS = ("tokio_postgres::connect", "Config::connect", "NoTls", "VerifiedTls")
TLS_OWNER = "postgres_tls.rs"
# `Config::connect` and the TLS handshake take an argument; the pooled `connect()` takes none.
CONNECT_WITH_ARGUMENT = re.compile(r"\.connect\s*(?:::\s*<[^>]*>\s*)?\(\s*[^)\s]")
# The one connect call with an argument that the TLS owner may have.
TLS_HANDSHAKE = "self.connector.connect(self.name, stream)"
POOLED_SOURCES = re.compile(r"\.(connect|connect_challenge|checkout)\s*\(")
# `ROLLBACK TO` keeps the transaction open.
TRANSACTION_CONTROL = re.compile(
    r"^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK(?!\s+TO\b)|ABORT)\b", re.IGNORECASE
)
STATEMENT_CALL = re.compile(
    r'\.\s*(batch_execute|execute|query|query_one|query_opt|query_raw|simple_query)'
    r'\s*\(\s*(?:r#*)?"((?:[^"\\]|\\.)*)"',
    re.DOTALL,
)
OPAQUE_STATEMENT_CALL = re.compile(
    r"\.\s*(batch_execute|simple_query)\s*\(\s*(?![r\"])[^)]"
)
RECEIVER = re.compile(r"([A-Za-z_][A-Za-z0-9_]*(?:\s*\.\s*[A-Za-z_][A-Za-z0-9_]*)*)\s*$")
FUNCTION = re.compile(r"\bfn\s+[A-Za-z_][A-Za-z0-9_]*\s*")


def balanced_end(text: str, start: int, opening: str, closing: str) -> int:
    depth = 0
    for index in range(start, len(text)):
        if text[index] == opening:
            depth += 1
        elif text[index] == closing:
            depth -= 1
            if depth == 0:
                return index
    return -1


def parameters(text: str, call_start: int) -> dict[str, str]:
    functions = [match for match in FUNCTION.finditer(text, 0, call_start)]
    if not functions:
        return {}
    opening = functions[-1].end()
    if text[opening] == "<":
        opening = balanced_end(text, opening, "<", ">") + 1
        while text[opening].isspace():
            opening += 1
    if text[opening] != "(":
        return {}
    index = balanced_end(text, opening, "(", ")")
    if index < 0:
        return {}
    result: dict[str, str] = {}
    for part in text[opening + 1 : index].split(","):
        name, separator, type_ = part.partition(":")
        if separator:
            result[name.strip().removeprefix("mut ").strip()] = type_.strip()
    return result


def receiver_kind(text: str, call_start: int, receiver: str) -> str:
    root = receiver.split(".")[0].strip()
    if root == "self":
        field = receiver.split(".")[1].strip() if "." in receiver else ""
        if field and re.search(rf"\b{field}\s*:\s*PooledClient\b", text):
            return "pooled"
        return f"self field `{receiver}` is not a `PooledClient`"
    params = parameters(text, call_start)
    if root in params:
        if "PooledClient" in params[root]:
            return "pooled"
        return f"parameter `{root}: {params[root]}` is not a `PooledClient`"
    bindings = list(re.finditer(rf"\blet\s+(?:mut\s+)?{root}\b[^;]*;", text[:call_start]))
    if not bindings:
        return f"receiver `{receiver}` has no local binding or parameter"
    if POOLED_SOURCES.search(bindings[-1].group(0)):
        return "pooled"
    return f"local `{root}` is not bound from `connect()`, `connect_challenge()`, or `checkout()`"


def check(source_dir: Path) -> tuple[list[str], int]:
    violations: list[str] = []
    checked = 0
    for path in sorted(source_dir.rglob("*.rs")):
        relative = path.relative_to(source_dir)
        if path.name.endswith("_tests.rs") or any(part.endswith("_tests") for part in relative.parts[:-1]):
            continue
        text = path.read_text(encoding="utf-8")
        if path.name == CONNECT_OWNER:
            continue
        for match in [] if path.name == STATEMENT_CACHE_OWNER else DRIVER_CLIENT.finditer(text):
            line = text[: match.start()].count("\n") + 1
            name = match.group(1) or match.group(2)
            violations.append(
                f"{relative}:{line}: `tokio_postgres::{name}` skips the statement cache; "
                f"use `statement_cache::{name}`"
            )
        for word in CONNECT_WORDS:
            if word in text and not (path.name == TLS_OWNER and word == "VerifiedTls"):
                line = text[: text.index(word)].count("\n") + 1
                violations.append(f"{relative}:{line}: `{word}` outside the pool; use `connect()`")
        match = CONNECT_WITH_ARGUMENT.search(
            text.replace(TLS_HANDSHAKE, "") if path.name == TLS_OWNER else text
        )
        if match:
            line = text[: match.start()].count("\n") + 1
            violations.append(f"{relative}:{line}: `connect` with an argument outside the pool; use `connect()`")
        if path.name not in OPEN_CALLERS and "connection_pool::open" in text:
            line = text[: text.index("connection_pool::open")].count("\n") + 1
            violations.append(
                f"{relative}:{line}: `connection_pool::open` outside the startup gate; use `connect()`"
            )
        if path.name == MAINTENANCE_OWNER:
            continue
        # Only the first copy of the one forwarding method is exempt. Spaces keep the offsets of the lines.
        blank = re.sub(r"[^\n]", " ", BATCH_EXECUTE_FORWARD)
        statements = text.replace(BATCH_EXECUTE_FORWARD, blank, 1) if path.name == STATEMENT_CACHE_OWNER else text
        for match in OPAQUE_STATEMENT_CALL.finditer(statements):
            line = text[: match.start()].count("\n") + 1
            violations.append(
                f"{relative}:{line}: `{match.group(1)}` argument is not a string literal; "
                "the check cannot read it"
            )
        for match in STATEMENT_CALL.finditer(text):
            method, statement = match.group(1), match.group(2)
            if not TRANSACTION_CONTROL.match(statement):
                continue
            checked += 1
            line = text[: match.start()].count("\n") + 1
            first_word = statement.split()[0].upper()
            if method != "batch_execute":
                violations.append(
                    f"{relative}:{line}: `{first_word}` runs through `{method}`; "
                    "use `batch_execute` so the pool records it"
                )
                continue
            receiver_match = RECEIVER.search(text, 0, match.start())
            receiver = re.sub(r"\s+", "", receiver_match.group(1)) if receiver_match else ""
            kind = receiver_kind(text, match.start(), receiver)
            if kind != "pooled":
                violations.append(f"{relative}:{line}: `{first_word}` on {kind}")
    return violations, checked


SAMPLES = {
    "pass_pool.rs": """
impl PostgresProjectReader {
    async fn read(&self, scope: &ProjectScope) -> Result<(), ProjectReadError> {
        let client = self.connect().await?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(read_error)?;
        finish(&client).await
    }
}

async fn finish(client: &PooledClient) -> Result<(), ProjectReadError> {
    client.batch_execute(r"COMMIT").await.map_err(read_error)
}

pub struct Settled {
    client: PooledClient,
}

impl Settled {
    pub async fn rollback(self) -> Result<(), ProjectReadError> {
        self.client.batch_execute("ROLLBACK").await.map_err(read_error)
    }
}
""",
    "fail_parameter.rs": """
async fn read_settlement(
    client: &crate::statement_cache::Client,
    receipt_id: &str,
) -> Result<(), ProjectReadError> {
    client
        .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await
        .map_err(read_error)
}
""",
    "fail_generic.rs": """
async fn run<C: Deref<Target = Client>>(client: &C) -> Result<(), tokio_postgres::Error> {
    client.batch_execute("ROLLBACK").await
}
""",
    "fail_open.rs": """
async fn gate(url: &str) -> Result<(), tokio_postgres::Error> {
    let client = crate::connection_pool::open(url).await?;
    client.batch_execute("ROLLBACK TO checkpoint").await
}
""",
    "fail_method.rs": """
async fn begin(client: &PooledClient) -> Result<u64, tokio_postgres::Error> {
    client.execute("BEGIN", &[]).await
}
""",
    "fail_connect.rs": """
async fn open(url: &str) -> Result<crate::statement_cache::Client, tokio_postgres::Error> {
    let (client, connection) = tokio_postgres::connect(url, NoTls).await?;
    Ok(client)
}
""",
    "fail_config_connect.rs": """
async fn open(config: &Config) -> Result<crate::statement_cache::Client, tokio_postgres::Error> {
    let (client, _connection) = config.connect(NoTls).await?;
    Ok(client)
}
""",
    "fail_config_parameter.rs": """
async fn open<T>(config: &Config, tls: T) -> Result<crate::statement_cache::Client, tokio_postgres::Error> {
    let (client, _connection) = config.connect(tls).await?;
    Ok(client)
}
""",
    "fail_config_turbofish.rs": """
async fn open(config: &Config) -> Result<crate::statement_cache::Client, tokio_postgres::Error> {
    let (client, _connection) = config.connect::<Tls>(make_tls()).await?;
    Ok(client)
}
""",
    "postgres_tls.rs": """
async fn handshake(self, stream: Socket) -> io::Result<Stream> {
    let stream = self.connector.connect(self.name, stream).await?;
    let (client, _connection) = self.config.connect(tls).await?;
    Ok(stream)
}
""",
    "fail_local.rs": """
async fn replay(store: &Store) -> Result<(), ProjectReadError> {
    let client = store.raw_client().await?;
    client.batch_execute("BEGIN").await.map_err(read_error)
}
""",
    "fail_driver_client.rs": """
use tokio_postgres::{Client, Row};

async fn read(transaction: &tokio_postgres::Transaction<'_>) -> Vec<Row> {
    Vec::new()
}
""",
    "statement_cache.rs": """
pub(crate) struct Client {
    connection: tokio_postgres::Client,
}

impl Client {
    pub(crate) async fn batch_execute(&self, text: &str) -> Result<(), Error> {
        #[cfg(test)]
        let _answer = waits::sent();
        self.connection.batch_execute(text).await
    }

    pub(crate) async fn open(&self, statement: &str) -> Result<(), Error> {
        self.connection.batch_execute(statement).await?;
        self.connection.batch_execute("BEGIN").await
    }
}

impl Transaction<'_> {
    pub(crate) async fn batch_execute(&self, text: &str) -> Result<(), Error> {
        self.connection.batch_execute(text).await
    }
}
""",
    "fail_opaque.rs": """
async fn apply(client: &PooledClient, statement: &str) -> Result<(), tokio_postgres::Error> {
    client.batch_execute(statement).await
}
""",
    "ignored_tests.rs": """
async fn raw(client: &crate::statement_cache::Client) {
    client.batch_execute("BEGIN").await.unwrap();
}
""",
    "ignored_tests/support.rs": """
async fn stores() {
    let (admin, connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    admin.batch_execute(&format!("BEGIN {}", 1)).await.unwrap();
}
""",
    "storage_activation.rs": """
async fn apply(client: &crate::statement_cache::Client) -> Result<(), tokio_postgres::Error> {
    let client = crate::connection_pool::open(admin_url).await?;
    client.batch_execute("BEGIN").await
}
""",
}


def self_test() -> None:
    with tempfile.TemporaryDirectory() as directory:
        source_dir = Path(directory)
        for name, body in SAMPLES.items():
            (source_dir / name).parent.mkdir(parents=True, exist_ok=True)
            (source_dir / name).write_text(body, encoding="utf-8")
        violations, checked = check(source_dir)
    assert checked == 8, checked
    expected = [
        "fail_config_connect.rs:3: `NoTls` outside the pool; use `connect()`",
        "fail_config_connect.rs:3: `connect` with an argument outside the pool; use `connect()`",
        "fail_config_parameter.rs:3: `connect` with an argument outside the pool; use `connect()`",
        "fail_config_turbofish.rs:3: `connect` with an argument outside the pool; use `connect()`",
        "fail_connect.rs:3: `tokio_postgres::connect` outside the pool; use `connect()`",
        "fail_connect.rs:3: `NoTls` outside the pool; use `connect()`",
        "fail_driver_client.rs:2: `tokio_postgres::Client` skips the statement cache; use `statement_cache::Client`",
        "fail_driver_client.rs:4: `tokio_postgres::Transaction` skips the statement cache; "
        "use `statement_cache::Transaction`",
        "fail_generic.rs:3: `ROLLBACK` on parameter `client: &C` is not a `PooledClient`",
        "fail_local.rs:4: `BEGIN` on local `client` is not bound from `connect()`, "
        "`connect_challenge()`, or `checkout()`",
        "fail_method.rs:3: `BEGIN` runs through `execute`; use `batch_execute` so the pool records it",
        "fail_opaque.rs:3: `batch_execute` argument is not a string literal; the check cannot read it",
        "fail_open.rs:3: `connection_pool::open` outside the startup gate; use `connect()`",
        "fail_parameter.rs:7: `BEGIN` on parameter `client: &crate::statement_cache::Client` is not a "
        "`PooledClient`",
        "postgres_tls.rs:4: `connect` with an argument outside the pool; use `connect()`",
        "statement_cache.rs:14: `batch_execute` argument is not a string literal; the check cannot read it",
        "statement_cache.rs:21: `batch_execute` argument is not a string literal; the check cannot read it",
        "statement_cache.rs:15: `BEGIN` on self field `self.connection` is not a `PooledClient`",
    ]
    assert violations == expected, violations
    print("verify-transaction-control-receivers self-test passed")


def main() -> None:
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    violations, checked = check(SOURCE_DIR)
    if violations:
        raise SystemExit(
            "Transaction control must run through PooledClient::batch_execute:\n"
            + "\n".join(violations)
        )
    print(f"verified {checked} transaction-control statements on PooledClient receivers")


if __name__ == "__main__":
    main()
