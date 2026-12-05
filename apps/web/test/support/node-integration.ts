import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
  StoryOSProtocolError,
  createProject,
  createProjectChallenge,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { SECURITY_POLICY_REVISION } from "../../src/client-identity.ts";

const execFileAsync = promisify(execFile);

export interface StoryOSServer {
  readonly baseUrl: string;
  readonly server: ChildProcess;
  /** The stderr bytes that the Server wrote up to now. */
  readonly stderr: () => string;
}

export function sessionFetch(baseUrl: string, sessionHandle?: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", baseUrl);
    if (sessionHandle !== undefined && sessionHandle.length > 0) {
      headers.set("cookie", `storyos_session=${sessionHandle}`);
    }
    return fetch(input, { ...init, headers });
  };
}

function childEnv(overrides: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, overrides);
  return env;
}

/** The Command Challenge secret of a test Server that sets no secret of its own. */
export const TEST_CHALLENGE_SECRET = "test-only-challenge-secret-that-is-at-least-thirty-two-bytes";

export async function startStoryOSServer(options: {
  readonly bind?: string;
  readonly repositoryRoot: string;
  readonly serverBinary: string;
  readonly webRoot?: string;
  readonly sessions?: Readonly<Record<string, string>>;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly databaseUrl?: string;
  /** `null` starts a deployment that offers no model destination. */
  readonly modelDestination?: "host_fake" | null;
}): Promise<StoryOSServer> {
  const { bind = "127.0.0.1:0", repositoryRoot, serverBinary, sessions } = options;
  const webRoot = options.webRoot ?? join(dirname(serverBinary), "web");
  const env = childEnv({
    STORYOS_WORKER: "0",
    STORYOS_MODEL_DESTINATION: "host_fake",
    ...(options.extraEnv ?? {}),
  });
  if (options.modelDestination === null) delete env.STORYOS_MODEL_DESTINATION;
  const databaseUrl = options.databaseUrl ?? process.env.STORYOS_TEST_DATABASE_URL;
  if (databaseUrl !== undefined) {
    env.STORYOS_DATABASE_URL = databaseUrl;
  }
  env.STORYOS_CHALLENGE_SECRET = options.extraEnv?.STORYOS_CHALLENGE_SECRET ?? TEST_CHALLENGE_SECRET;
  if (sessions !== undefined) {
    env.STORYOS_BOOTSTRAP_SESSIONS = JSON.stringify(sessions);
    if (Object.keys(sessions).length !== 1) {
      env.STORYOS_TEST_ALLOW_MULTIPLE_BOOTSTRAP_SESSIONS = "1";
    }
  } else if (env.STORYOS_BOOTSTRAP_SESSIONS === undefined) {
    env.STORYOS_BOOTSTRAP_SESSIONS = JSON.stringify({
      "session-a": "018f0000-0000-7001-8000-000000000001",
    });
  }
  return new Promise((resolve, reject) => {
    const server = spawn(serverBinary, ["--bind", bind, "--web-root", webRoot], {
      cwd: repositoryRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const fail = (error: Error): void => {
      clearTimeout(timeout);
      server.kill("SIGTERM");
      reject(error);
    };
    const timeout = setTimeout(
      () => fail(new Error(`StoryOS Server did not become ready: ${stderr}`)),
      5_000,
    );
    server.once("error", fail);
    server.once("exit", (code) => {
      fail(new Error(`StoryOS Server exited with ${code}: ${stderr}`));
    });
    server.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    server.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const baseUrl = stdout.match(/^STORYOS_SERVER_URL=(http:\/\/[^\s]+)$/m)?.[1];
      if (baseUrl !== undefined) {
        clearTimeout(timeout);
        resolve({ baseUrl, server, stderr: () => stderr });
      }
    });
  });
}

export async function stopStoryOSServer(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null) return;
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}

interface StoryOSWorkerOptions {
  readonly repositoryRoot: string;
  readonly workerBinary: string;
  readonly args: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly databaseUrl?: string;
  /** The time limit of the process. The default is 15 seconds. */
  readonly timeoutMs?: number;
}

export async function runStoryOSWorker(options: StoryOSWorkerOptions): Promise<void> {
  await runStoryOSWorkerStderr(options);
}

/** Runs the Worker binary to its exit and returns its stderr. */
export async function runStoryOSWorkerStderr(options: StoryOSWorkerOptions): Promise<string> {
  const env = childEnv(options.extraEnv ?? {});
  const databaseUrl = options.databaseUrl ?? process.env.STORYOS_TEST_DATABASE_URL;
  if (databaseUrl !== undefined) {
    env.STORYOS_DATABASE_URL = databaseUrl;
  }
  const { stderr } = await execFileAsync(options.workerBinary, [...options.args], {
    cwd: options.repositoryRoot,
    env,
    timeout: options.timeoutMs ?? 15_000,
    killSignal: "SIGKILL",
  });
  return stderr;
}

/** Creates one empty Project through the public protocol and returns its Project ID. */
export async function createEmptyProject(options: {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly createKey: string;
  readonly correlationId: string;
  readonly title: string;
}): Promise<string> {
  const { baseUrl, fetchImpl, createKey } = options;
  const createRequest = {
    command_schema: "storyos.command.create-project.request.v1" as const,
    create_project_input: {
      title: options.title,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: options.correlationId,
    },
    idempotency_key: createKey,
  };
  const created = await createProjectChallenge({ baseUrl, request: createRequest, fetchImpl });
  await createProject({
    baseUrl,
    fetchImpl,
    idempotencyKey: createKey,
    antiForgery: created.nonce,
    request: {
      command_schema: createRequest.command_schema,
      prospective_project_id: created.prospective_project_id,
      create_project_input: createRequest.create_project_input,
    },
  });
  return created.prospective_project_id;
}

export async function queryStoryOSPostgres(query: string): Promise<string> {
  const container = process.env.STORYOS_TEST_POSTGRES_CONTAINER;
  assert.ok(container, "run through scripts/verify-project-scope.sh");
  const { stdout } = await execFileAsync("docker", [
    "exec", container, "psql", "-XAt", "-U", "postgres", "-c", query,
  ], { maxBuffer: 4 * 1024 * 1024 });
  return stdout.trim();
}

export async function exportSettlementReceipt(options: {
  readonly ownerUserId: string;
  readonly projectId: string;
  readonly exportId: string;
  readonly operationsTable:
    | "human_readable_manuscript_export_operations"
    | "project_export_operations";
}): Promise<string> {
  return queryStoryOSPostgres(`
    SELECT receipt.result_kind || ' ' || (receipt.result_payload->>'reason')
      FROM storyos.domain_receipts AS receipt
      JOIN storyos.${options.operationsTable} AS operation
        ON operation.owner_user_id = receipt.owner_user_id
       AND operation.project_id = receipt.project_id
       AND operation.author_command_admission_id = receipt.author_command_admission_id
     WHERE operation.owner_user_id = '${options.ownerUserId}'::uuid
       AND operation.project_id = '${options.projectId}'::uuid
       AND operation.export_id = '${options.exportId}'::uuid;
  `);
}

/** Prepare one business command without spending real time on the quota window. */
export async function withChallengeBudget<Result>(
  projectId: string,
  action: () => Promise<Result>,
): Promise<Result> {
  await queryStoryOSPostgres(`
    UPDATE storyos.project_command_challenge_rate_windows SET issued_count = 0
     WHERE project_id = '${projectId}'::uuid;
  `);
  return action();
}

export function requireStoryOSProtocolError(error: unknown): StoryOSProtocolError {
  assert.ok(error instanceof StoryOSProtocolError);
  return error;
}
