use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde_json::{Value, json};
use ts_rs::{Config, TS};

use crate::digest::sha256_prefixed;
use crate::release1::{
    ACTIVITY_PROFILE, API_MAJOR, ArtifactDigests, AuthoritativeChapterRevision,
    COMPATIBILITY_PROFILE, CONTRACT_REVISION, ControlledProject, CurrentChapter, DigestAlgorithm,
    DigestValue, ENVELOPE_PROFILE, ENVELOPE_VERSION, FirstLine, GENERATED_CLIENT_REVISION,
    LIMIT_PROFILE_REVISION, ManuscriptBlock, ManuscriptBlockKind, PROBLEM_PROFILE,
    PUBLIC_PROTOCOL_RELEASE, ProjectOpenState, ProjectScope, QueryOperation,
    RELEASE_IDENTITY_SCHEMA_ID, REQUIRED_CAPABILITIES, Release1ProtocolProfile,
    SERVER_CONTRACT_REVISION, WEB_CLIENT_CONTRACT_REVISION, WORKER_CONTRACT_REVISION,
    protocol_profile,
};
use crate::release1_operation_registry::{
    ContractGraphEntry, GeneratedSchema, OpenApiMethod, OperationKind, RegisteredOperation,
};
use crate::release1_operation_table::registered_operations;
use crate::release1_route_catalog::ROUTE_CATALOG_PATH;
use crate::release1_wire::{json_bytes, schema_value};
const FIXTURE_DIGEST_PLACEHOLDER: &str = "sha256:self-normalized";
const GENERATED_DIRECTORY: &str = "generated";
/// The PostgreSQL adapter writes this directory, so the check does not own its files.
const PERSISTENCE_CATALOG_DIRECTORY: &str = "generated/persistence-catalog";
const OPENAPI_PATH: &str = "generated/openapi/storyos-public-release-1.yaml";
const TYPESCRIPT_CLIENT_PATH: &str = "generated/typescript/storyos-public-release-1/client.mjs";
const PROJECT_ACTIVITY_MODULE_PATH: &str =
    "generated/typescript/storyos-public-release-1/project-activity.mjs";
const PROJECT_ACTIVITY_DECLARATION_PATH: &str =
    "generated/typescript/storyos-public-release-1/project-activity.d.mts";
const TYPESCRIPT_DECLARATION_PATH: &str =
    "generated/typescript/storyos-public-release-1/client.d.mts";
const RELEASE_PROFILE_MODULE_PATH: &str =
    "generated/typescript/storyos-public-release-1/release-profile.mjs";
const RELEASE_PROFILE_DECLARATION_PATH: &str =
    "generated/typescript/storyos-public-release-1/release-profile.d.mts";
const REVIEWED_CONTRACT_GRAPH_SHA256: &str =
    "sha256:41d957227482c9c84ba17fbf5c7b0220765b9adf7692c67a61b31b0946f73003";

type GeneratedFile = (&'static str, Vec<u8>);

#[path = "release1_typescript_client.rs"]
mod release1_typescript_client;

#[path = "release1_operation_writer.rs"]
mod release1_operation_writer;
use release1_operation_writer::{fixture_files, table_source};

/// The operations of the table, and the artifact parts that the table writer writes for them.
struct ArtifactSource {
    operations: Vec<&'static RegisteredOperation>,
    openapi_methods: Vec<OpenApiMethod>,
    schemas: Vec<GeneratedSchema>,
    typescript_types: Vec<String>,
    route_catalog: Vec<u8>,
}

struct Release1ArtifactAssembly {
    route_catalog: Vec<u8>,
    openapi: Vec<u8>,
    schemas: Vec<GeneratedSchema>,
    typescript_client: Vec<u8>,
    typescript_declaration: Vec<u8>,
    release_profile_declaration: Vec<u8>,
    profile: Release1ProtocolProfile,
}

fn release1_artifact_assembly() -> Release1ArtifactAssembly {
    let ArtifactSource {
        operations,
        openapi_methods,
        schemas,
        typescript_types,
        route_catalog,
    } = table_source();
    let openapi = openapi_bytes(openapi_methods, &operations);
    let typescript_client = typescript_client_bytes(&operations);
    let typescript_declaration = typescript_declaration_bytes(typescript_types, &operations);
    let release_profile_declaration = release_profile_declaration_bytes();
    let contract_graph = contract_graph_bytes_of(&operations);
    let typescript = [
        typescript_client.as_slice(),
        b"\n--declaration--\n",
        typescript_declaration.as_slice(),
        b"\n--release-profile-declaration--\n",
        release_profile_declaration.as_slice(),
    ]
    .concat();

    let mut profile = protocol_profile(ArtifactDigests {
        contract_graph: sha256_prefixed(contract_graph.as_slice()),
        openapi: sha256_prefixed(openapi.as_slice()),
        json_schema_catalog: sha256_prefixed(schema_catalog_bytes(&schemas, &operations)),
        typescript: sha256_prefixed(typescript),
        fixture_corpus: FIXTURE_DIGEST_PLACEHOLDER.to_owned(),
    });
    let fixture_corpus = fixture_files(&profile)
        .into_iter()
        .flat_map(|(_, bytes)| bytes)
        .collect::<Vec<_>>();
    profile.release_identity.fixture_corpus_digest = sha256_prefixed(fixture_corpus);
    Release1ArtifactAssembly {
        route_catalog,
        openapi,
        schemas,
        typescript_client,
        typescript_declaration,
        release_profile_declaration,
        profile,
    }
}

/// Build the one active Release 1 protocol profile from the Rust contract source.
pub fn release1_protocol_profile() -> Release1ProtocolProfile {
    static PROFILE: LazyLock<Release1ProtocolProfile> =
        LazyLock::new(|| release1_artifact_assembly().profile);
    PROFILE.clone()
}

/// Write all checked-in artifacts for the implemented Release 1 profile route.
pub fn write_release1_artifacts(repo_root: &Path) -> io::Result<()> {
    check_contract_graph(&contract_graph_bytes())?;
    for (relative_path, bytes) in generated_files() {
        let path = repo_root.join(relative_path);
        let parent = path.parent().expect("generated artifact path has a parent");
        fs::create_dir_all(parent).map_err(|source| path_error(parent, source))?;
        fs::write(&path, bytes).map_err(|source| path_error(&path, source))?;
    }
    Ok(())
}

/// Fail when any checked-in generated artifact differs from Rust-source generation.
pub fn check_release1_artifacts(repo_root: &Path) -> io::Result<()> {
    check_contract_graph(&contract_graph_bytes())?;
    let mut emitted = BTreeSet::new();
    for (relative_path, expected) in generated_files() {
        let path = repo_root.join(relative_path);
        let actual = match fs::read(&path) {
            Ok(actual) => actual,
            Err(source) if source.kind() == io::ErrorKind::NotFound => {
                return Err(stale_artifact(&path));
            }
            Err(source) => return Err(path_error(&path, source)),
        };
        if actual != expected {
            return Err(stale_artifact(&path));
        }
        emitted.insert(path);
    }
    let stray = files_under(
        &repo_root.join(GENERATED_DIRECTORY),
        &repo_root.join(PERSISTENCE_CATALOG_DIRECTORY),
    )?
    .into_iter()
    .find(|path| !emitted.contains(path));
    match stray {
        Some(path) => Err(stray_artifact(&path)),
        None => Ok(()),
    }
}

/// The files under a directory, in path order, without the files under the excluded directory.
fn files_under(directory: &Path, excluded: &Path) -> io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    let mut directories = vec![directory.to_path_buf()];
    while let Some(directory) = directories.pop() {
        let entries = fs::read_dir(&directory).map_err(|source| path_error(&directory, source))?;
        for entry in entries {
            let entry = entry.map_err(|source| path_error(&directory, source))?;
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|source| path_error(&path, source))?;
            if file_type.is_dir() {
                if path != excluded {
                    directories.push(path);
                }
            } else {
                files.push(path);
            }
        }
    }
    files.sort_unstable();
    Ok(files)
}

fn generated_files() -> Vec<GeneratedFile> {
    let Release1ArtifactAssembly {
        route_catalog,
        openapi,
        schemas,
        typescript_client,
        typescript_declaration,
        release_profile_declaration,
        profile,
    } = release1_artifact_assembly();
    let profile_json =
        serde_json::to_string_pretty(&profile).expect("protocol profile should serialize");
    let profile_module = format!("// @generated by storyos-contracts; do not edit.\nexport const RELEASE_1_PROTOCOL_PROFILE = Object.freeze({profile_json});\n").into_bytes();
    let mut generated = vec![
        (
            "generated/json-schema/storyos-web-assets/manifest.schema.json",
            json_bytes(&schema_value::<crate::web_assets::WebAssetManifest>(
                crate::web_assets::WEB_ASSET_SCHEMA,
                "StoryOS Web Asset Manifest",
            )),
        ),
        (OPENAPI_PATH, openapi),
    ];
    generated.extend(
        schemas
            .into_iter()
            .map(|schema| (schema.path, schema.bytes)),
    );
    generated.extend([
        (TYPESCRIPT_CLIENT_PATH, typescript_client),
        (TYPESCRIPT_DECLARATION_PATH, typescript_declaration),
        (PROJECT_ACTIVITY_MODULE_PATH, {
            let events = crate::release1_project_activity::ProjectActivityKind::ALL
                .iter()
                .map(|kind| (kind.as_str(), kind.event_schemas()))
                .collect::<std::collections::BTreeMap<_, _>>();
            let json = serde_json::to_string_pretty(&events)
                .expect("implemented Project Activity events should serialize");
            format!("// @generated by storyos-contracts; do not edit.\nexport const IMPLEMENTED_PROJECT_ACTIVITY_EVENTS = Object.freeze({json});\n")
                .into_bytes()
        }),
        (
            PROJECT_ACTIVITY_DECLARATION_PATH,
            b"// @generated by storyos-contracts; do not edit.\nexport declare const IMPLEMENTED_PROJECT_ACTIVITY_EVENTS: Readonly<Record<string, readonly string[]>>;\n".to_vec(),
        ),
        (RELEASE_PROFILE_MODULE_PATH, profile_module),
        (
            RELEASE_PROFILE_DECLARATION_PATH,
            release_profile_declaration,
        ),
        (ROUTE_CATALOG_PATH, route_catalog),
    ]);
    generated.extend(fixture_files(&profile));
    generated
}

fn path_error(path: &Path, source: io::Error) -> io::Error {
    io::Error::new(source.kind(), format!("{}: {source}", path.display()))
}

fn stale_artifact(path: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!(
            "{} is missing or stale; run `make generate-contracts`",
            path.display()
        ),
    )
}

fn stray_artifact(path: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!(
            "{} is stale: the generator does not emit it; remove the file",
            path.display()
        ),
    )
}

fn check_contract_graph(graph: &[u8]) -> io::Result<()> {
    let graph_digest = sha256_prefixed(graph);
    if graph_digest != REVIEWED_CONTRACT_GRAPH_SHA256 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Release 1 profile drifted: graph {graph_digest}"),
        ));
    }
    Ok(())
}

fn contract_graph_bytes() -> Vec<u8> {
    contract_graph_bytes_of(&registered_operations().collect::<Vec<_>>())
}

fn contract_graph_bytes_of(operations: &[&RegisteredOperation]) -> Vec<u8> {
    let operations = operations
        .iter()
        .map(|registered| match registered.graph {
            ContractGraphEntry::Preconditions(preconditions) => {
                operation_graph(registered.operation, registered.kind, preconditions)
            }
        })
        .collect::<Vec<_>>();
    serde_json::to_vec(&json!({
        "schema_id": "storyos.contract-graph.release-1-profile-slice.v1",
        "contract_revision": CONTRACT_REVISION,
        "operations": operations,
        "release": {
            "api_major": API_MAJOR, "public_protocol_release": PUBLIC_PROTOCOL_RELEASE, "envelope_version": ENVELOPE_VERSION,
            "envelope_profile": ENVELOPE_PROFILE, "problem_profile": PROBLEM_PROFILE, "activity_profile": ACTIVITY_PROFILE,
            "limit_profile_revision": LIMIT_PROFILE_REVISION, "compatibility_profile": COMPATIBILITY_PROFILE,
            "release_identity_schema": RELEASE_IDENTITY_SCHEMA_ID, "mismatch_code": "upgrade_required",
            "web_client_contract_revision": WEB_CLIENT_CONTRACT_REVISION, "server_contract_revision": SERVER_CONTRACT_REVISION,
            "worker_contract_revision": WORKER_CONTRACT_REVISION, "generated_client_revision": GENERATED_CLIENT_REVISION,
            "required_capabilities": REQUIRED_CAPABILITIES,
        },
    }))
    .expect("the contract graph contains only serializable values")
}

fn operation_graph(
    operation: &QueryOperation,
    kind: OperationKind,
    preconditions: &[&str],
) -> Value {
    json!({
        "operation_id": operation.operation_id, "kind": kind.as_str(), "method": operation.method.as_str(),
        "path": operation.path, "request_schema": operation.request_schema,
        "response_schema": operation.response_schema, "preconditions": preconditions,
        "http_statuses": operation.responses.iter().map(|(status, _)| status).collect::<Vec<_>>(),
        "fixtures": [operation.fixture],
        "generated": ["openapi", "json_schema", "typescript_client", "golden_wire"]
    })
}

fn openapi_bytes(methods: Vec<OpenApiMethod>, operations: &[&RegisteredOperation]) -> Vec<u8> {
    let mut path_items: Vec<OpenApiMethod> = Vec::new();
    for method in methods {
        match path_items.iter_mut().find(|item| item.path == method.path) {
            Some(item) => item.yaml.push_str(&method.yaml),
            None => path_items.push(method),
        }
    }
    let paths = path_items
        .iter()
        .map(|item| format!("  {}:\n{}", item.path, item.yaml))
        .collect::<String>();
    let implemented_slice = implemented_operation_ids(operations).join(",");
    format!(
        "openapi: 3.1.0\ninfo:\n  title: StoryOS Public Release 1\n  version: {PUBLIC_PROTOCOL_RELEASE}\n  x-storyos-contract-revision: {CONTRACT_REVISION}\n  x-storyos-implemented-slice: {implemented_slice}\npaths:\n{paths}components: {{}}\n",
    ).into_bytes()
}

/// The release identity digests this schema catalog. The generator does not write it, because
/// no reader needs the file.
fn schema_catalog_bytes(
    schemas: &[GeneratedSchema],
    operations: &[&RegisteredOperation],
) -> Vec<u8> {
    json_bytes(&json!({
        "schema_id": "storyos.schema-catalog.v1", "public_protocol_release": PUBLIC_PROTOCOL_RELEASE,
        "implemented_operations": implemented_operation_ids(operations),
        "schemas": schemas.iter().map(|schema| json!({
            "schema_id": schema.schema_id, "path": schema.path, "sha256": sha256_prefixed(&schema.bytes)
        })).collect::<Vec<_>>()
    }))
}

fn implemented_operation_ids(operations: &[&RegisteredOperation]) -> Vec<&'static str> {
    operations
        .iter()
        .map(|registered| registered.operation.operation_id)
        .collect()
}

fn typescript_client_bytes(operations: &[&RegisteredOperation]) -> Vec<u8> {
    let preamble = format!(
        concat!(
            "// @generated by storyos-contracts; do not edit.\n",
            "export const GENERATED_CLIENT_REVISION = \"{}\";\n\n{}",
            "export class StoryOSProtocolError extends Error {{\n",
            "  constructor(code, message, details = {{}}) {{\n    super(message);\n    this.name = \"StoryOSProtocolError\";\n",
            "    this.code = code;\n    this.status = details.status;\n    this.responseBody = details.responseBody;\n    this.retryAfterSeconds = details.retryAfterSeconds;\n  }}\n}}\n\n",
            "async function queryJson({{ baseUrl, path, queryHeaders = {{}}, fetchImpl = globalThis.fetch, signal }}) {{\n",
            "  if (typeof baseUrl !== \"string\" || baseUrl.length === 0) throw new TypeError(\"StoryOS query requires a non-empty baseUrl\");\n",
            "  if (typeof fetchImpl !== \"function\") throw new TypeError(\"StoryOS query requires a fetch implementation\");\n",
            "  const headers = {{ accept: \"application/json\", ...queryHeaders }};\n",
            "  const response = await fetchImpl(new URL(path, baseUrl), {{ method: \"GET\", headers, credentials: \"same-origin\", signal }});\n",
            "  const responseBody = await response.text();\n",
            "  if (!response.ok) throw new StoryOSProtocolError(\"query_http_error\", `StoryOS query failed with HTTP ${{response.status}}`, {{ status: response.status, responseBody }});\n",
            "  try {{ return JSON.parse(responseBody); }} catch {{\n",
            "    throw new StoryOSProtocolError(\"query_invalid_json\", \"StoryOS query returned invalid JSON\", {{ status: response.status, responseBody }});\n  }}\n}}\n\n",
            "async function queryPostJson({{ baseUrl, path, body, queryHeaders = {{}}, fetchImpl = globalThis.fetch, signal }}) {{\n",
            "  if (typeof baseUrl !== \"string\" || baseUrl.length === 0) throw new TypeError(\"StoryOS query requires a non-empty baseUrl\");\n",
            "  if (typeof fetchImpl !== \"function\") throw new TypeError(\"StoryOS query requires a fetch implementation\");\n",
            "  const headers = {{ accept: \"application/json\", \"content-type\": \"application/json\", ...queryHeaders }};\n",
            "  const response = await fetchImpl(new URL(path, baseUrl), {{ method: \"POST\", headers, credentials: \"same-origin\", body: JSON.stringify(body), signal }});\n",
            "  const responseBody = await response.text();\n",
            "  if (!response.ok) throw new StoryOSProtocolError(\"query_http_error\", `StoryOS query failed with HTTP ${{response.status}}`, {{ status: response.status, responseBody }});\n",
            "  try {{ return JSON.parse(responseBody); }} catch {{\n",
            "    throw new StoryOSProtocolError(\"query_invalid_json\", \"StoryOS query returned invalid JSON\", {{ status: response.status, responseBody }});\n  }}\n}}\n\n",
            "async function queryText({{ baseUrl, path, queryHeaders = {{}}, fetchImpl = globalThis.fetch, signal }}) {{\n",
            "  if (typeof baseUrl !== \"string\" || baseUrl.length === 0) throw new TypeError(\"StoryOS query requires a non-empty baseUrl\");\n",
            "  if (typeof fetchImpl !== \"function\") throw new TypeError(\"StoryOS query requires a fetch implementation\");\n",
            "  const response = await fetchImpl(new URL(path, baseUrl), {{ method: \"GET\", headers: {{ ...queryHeaders }}, credentials: \"same-origin\", signal }});\n",
            "  const responseBody = await response.text();\n",
            "  if (!response.ok) throw new StoryOSProtocolError(\"query_http_error\", `StoryOS query failed with HTTP ${{response.status}}`, {{ status: response.status, responseBody }});\n",
            "  return responseBody;\n}}\n\n",
            "async function watchEvents({{ baseUrl, path, onAnswer, fetchImpl = globalThis.fetch, signal }}) {{\n",
            "  if (typeof baseUrl !== \"string\" || baseUrl.length === 0) throw new TypeError(\"StoryOS watch requires a non-empty baseUrl\");\n",
            "  if (typeof fetchImpl !== \"function\") throw new TypeError(\"StoryOS watch requires a fetch implementation\");\n",
            "  const response = await fetchImpl(new URL(path, baseUrl), {{ method: \"GET\", headers: {{ accept: \"text/event-stream\" }}, credentials: \"same-origin\", signal }});\n",
            "  if (!response.ok) throw new StoryOSProtocolError(\"query_http_error\", `StoryOS watch failed with HTTP ${{response.status}}`, {{ status: response.status, responseBody: await response.text() }});\n",
            "  const reader = response.body.getReader();\n",
            "  const decoder = new TextDecoder();\n",
            "  let buffer = \"\";\n",
            "  let data = [];\n",
            "  try {{\n",
            "    for (;;) {{\n",
            "      const {{ value, done }} = await reader.read();\n",
            "      if (done) return;\n",
            "      buffer += decoder.decode(value, {{ stream: true }});\n",
            "      for (let end = buffer.indexOf(\"\\n\"); end !== -1; end = buffer.indexOf(\"\\n\")) {{\n",
            "        const line = buffer.slice(0, end).replace(/\\r$/, \"\");\n",
            "        buffer = buffer.slice(end + 1);\n",
            "        if (line.startsWith(\"data:\")) data.push(line.slice(line.startsWith(\"data: \") ? 6 : 5));\n",
            "        if (line !== \"\" || data.length === 0) continue;\n",
            "        signal?.throwIfAborted();\n",
            "        const text = data.join(\"\\n\");\n",
            "        data = [];\n",
            "        let answer;\n",
            "        try {{ answer = JSON.parse(text); }} catch {{\n",
            "          throw new StoryOSProtocolError(\"query_invalid_json\", \"StoryOS watch returned invalid JSON\", {{ status: response.status, responseBody: text }});\n        }}\n",
            "        onAnswer(answer);\n",
            "      }}\n",
            "    }}\n",
            "  }} catch (error) {{\n",
            "    reader.cancel().catch(() => {{}});\n",
            "    throw error;\n",
            "  }}\n}}\n\n",
            "async function commandJson({{ baseUrl, path, body, method = \"POST\", commandHeaders = {{}}, fetchImpl = globalThis.fetch, signal }}) {{\n",
            "  if (typeof baseUrl !== \"string\" || baseUrl.length === 0) throw new TypeError(\"StoryOS command requires a non-empty baseUrl\");\n",
            "  if (typeof fetchImpl !== \"function\") throw new TypeError(\"StoryOS command requires a fetch implementation\");\n",
            "  const response = await fetchImpl(new URL(path, baseUrl), {{ method, headers: {{ accept: \"application/json\", \"content-type\": \"application/json\", ...commandHeaders }}, credentials: \"same-origin\", body: JSON.stringify(body), signal }});\n",
            "  const responseBody = await response.text();\n",
            "  if (!response.ok) {{\n    const retryAfter = response.headers.get(\"retry-after\");\n    const retryAfterSeconds = /^(?:[1-9]|[1-5][0-9]|60)$/.test(retryAfter ?? \"\") ? Number(retryAfter) : undefined;\n    throw new StoryOSProtocolError(\"command_http_error\", `StoryOS command failed with HTTP ${{response.status}}`, {{ status: response.status, responseBody, retryAfterSeconds }});\n  }}\n",
            "  try {{ return JSON.parse(responseBody); }} catch {{ throw new StoryOSProtocolError(\"command_invalid_json\", \"StoryOS command returned invalid JSON\", {{ status: response.status, responseBody }}); }}\n}}\n\n",
            "function canonicalJson(value) {{\n  if (Array.isArray(value)) return value.map(canonicalJson);\n  if (value && typeof value === \"object\") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));\n  return value;\n}}\n",
        ),
        GENERATED_CLIENT_REVISION,
        release1_typescript_client::operations_source(operations),
    );
    let operations = operations
        .iter()
        .map(|registered| release1_typescript_client::client_source(registered))
        .collect::<String>();
    (preamble + &operations).into_bytes()
}

fn typescript_declaration_bytes(
    typescript_types: Vec<String>,
    operations: &[&RegisteredOperation],
) -> Vec<u8> {
    let config = Config::default();
    let shared_types = [
        ProjectScope::decl(&config),
        ProjectOpenState::decl(&config),
        ControlledProject::decl(&config),
        ManuscriptBlockKind::decl(&config),
        FirstLine::decl(&config),
        ManuscriptBlock::decl(&config),
        AuthoritativeChapterRevision::decl(&config),
        CurrentChapter::decl(&config),
        DigestAlgorithm::decl(&config),
        DigestValue::decl(&config),
    ]
    .map(|declaration| format!("export {declaration}"));
    let types = shared_types
        .into_iter()
        .chain(typescript_types)
        .collect::<Vec<_>>()
        .join("\n\n");
    let functions = operations
        .iter()
        .map(|registered| release1_typescript_client::declaration_source(registered))
        .collect::<String>();
    format!(
        concat!(
            "// @generated by storyos-contracts; do not edit.\n{}\n\n",
            "export declare const GENERATED_CLIENT_REVISION: string;\n{}",
            "export declare class StoryOSProtocolError extends Error {{\n  readonly code: string;\n  readonly status?: number;\n  readonly responseBody?: string;\n  readonly retryAfterSeconds?: number;\n}}\n",
            "export interface StoryOSQueryOptions {{\n  baseUrl: string;\n  fetchImpl?: typeof fetch;\n  signal?: AbortSignal;\n}}\n",
            "{}",
        ),
        types,
        release1_typescript_client::operations_declaration(operations),
        functions,
    )
    .into_bytes()
}

// Keep this small generator beside the digest and output list that own it. The locked TypeScript
// migration contract permits generator changes only in this module, so extracting it would create
// an unauthorized production seam.
fn release_profile_declaration_bytes() -> Vec<u8> {
    concat!(
        "// @generated by storyos-contracts; do not edit.\n",
        "import type { Release1ProtocolProfile } from \"./client.mjs\";\n",
        "export declare const RELEASE_1_PROTOCOL_PROFILE: ",
        "Readonly<Release1ProtocolProfile>;\n",
    )
    .as_bytes()
    .to_vec()
}

#[cfg(test)]
#[path = "release1_create_project_artifacts_tests.rs"]
mod create_project_tests;

#[cfg(test)]
#[path = "release1_agent_run_artifacts_tests.rs"]
mod agent_run_tests;

#[cfg(test)]
#[path = "release1_receipt_sequence_artifacts_tests.rs"]
mod receipt_sequence_tests;

#[cfg(test)]
#[path = "release1_fixture_corpus_tests.rs"]
mod fixture_corpus_tests;

#[cfg(test)]
#[path = "release1_artifacts_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "release1_watch_artifacts_tests.rs"]
mod watch_tests;
