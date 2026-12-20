# Repeat the Worker measurement for Issue 2433

Use a disposable checkout on macOS. Make a release package on the original tree for the Server and storage executable. Keep that package for all runs. Use a new checkout of each source revision for the Worker. Make the two local changes below only in its [fake model](../../../../crates/storyos-adapter-fake-destination/src/lib.rs). The published Worker has neither change. No model credentials are necessary.

## Local input

After `let preview = stream_preview_plan::apply(create, &mut planned);`, give the final message its test text.

```rust
if !preview.is_empty() && let Ok(width) = std::env::var("R07_WIDTH") {
    planned.items[0].text =
        Some("x".repeat(storyos_application::PROVISIONAL_STREAM_EVENT_BOUND * 4 * width.parse::<usize>().unwrap()));
}
```

In `exchange`, before `let partial =`, call the stream sink of the Worker. For the separate comparison with one event per batch, set the local variable `bound` to 1 and multiply the number of bytes of each provisional text by 64. Keep the same final message.

```rust
if let (Some(first), Ok(width)) = (planned.items.first(), std::env::var("R07_WIDTH"))
    && first.item_id == "msg_stream_preview"
{
    let bound = storyos_application::PROVISIONAL_STREAM_EVENT_BOUND;
    let width: usize = width.parse().unwrap();
    let mut micros = Vec::new();
    for offset in 0..4 {
        let items: Vec<_> = (1..=bound).map(|n| {
            create_plan::assistant_item(
                "msg_stream_preview", StreamItemState::Provisional,
                &"x".repeat((offset * bound + n) * width),
            )
        }).collect();
        let started = std::time::Instant::now();
        assert_eq!(sink.append(&items).await, StreamControl::Continue);
        micros.push(started.elapsed().as_micros());
    }
    let started = std::time::Instant::now();
    assert_eq!(sink.append(&[]).await, StreamControl::Continue);
    micros.push(started.elapsed().as_micros());
    let started = std::time::Instant::now();
    assert_eq!(sink.append(&planned.items).await, StreamControl::Continue);
    micros.push(started.elapsed().as_micros());
    eprintln!("R07 {:?}", micros);
    return Observation::Terminal(ModelResponse {
        state: storyos_core::StreamItemState::Complete,
        items: planned.items,
        usage: ModelUsage::Unknown,
        cache_use: CacheUse::Unknown,
        response_reference: Some(reference),
    });
}
```

Build each Worker with `cargo build --locked -p storyos-worker-bin --bin storyos-worker`. Copy its `target/debug/storyos-worker` into the checkout with the package. Use `target/2433-worker-original` and `target/2433-worker-final` as the two names.

## Compare the two Workers

Save this script as `target/2433-worker.mjs` in the checkout with the package. It uses the existing Project and Run helpers. It starts one Worker per Run and checks the stored text and the answer after the Worker exits.

```js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startStoryOSServer, stopStoryOSServer, queryStoryOSPostgres as sql }
  from "../apps/web/test/support/node-integration.ts";
import { prepare, admitRun, id, inspectRun } from "../apps/web/test/support/acceptance.ts";

const run = promisify(execFile);
const server = await startStoryOSServer({
  serverBinary: process.cwd() + "/target/release-package/storyos-server",
  repositoryRoot: process.cwd()
});
try {
  let n = 0;
  for (const width of [1, 512]) {
    for (const version of process.argv.slice(2)) {
      ++n;
      const project = await prepare(server.baseUrl, id("243300" + n), "Rain", "2433" + n);
      const turn = await admitRun(server.baseUrl, project, id("24440" + n),
        "Comment on the rain. SCRIPT:stream_preview");
      const { stderr } = await run("/usr/bin/time", ["-l", "target/2433-worker-" + version, "--once"], {
        env: {
          STORYOS_DATABASE_URL: process.env.STORYOS_TEST_DATABASE_URL,
          STORYOS_MODEL_DESTINATION: "host_fake",
          R07_WIDTH: String(width)
        },
        timeout: 60000
      });
      const result = await inspectRun(server.baseUrl, project, turn.effect.run_id);
      const stored = await sql(`SELECT payload->'items'->0->>'item_id',
        length(payload->'items'->0->>'text'), payload->'items'->0->>'text'=repeat('x',${width * 256}),
        payload->'items'->0->>'state', jsonb_array_length(payload->'items')
        FROM storyos.model_attempts WHERE run_id='${turn.effect.run_id}' AND attempt_role='decision'`);
      const append_us = JSON.parse(stderr.match(/R07 (\[.*\])/)[1]);
      const peak_rss_bytes = Number(stderr.match(/(\d+)\s+maximum resident set size/)[1]);
      const [, real, user, system] = stderr.match(/([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/);
      assert.equal(result.status, "completed");
      assert.equal(result.decision.kind, "advisory");
      assert.equal(result.decision.text, "This passage is inspectable Host-fake advice. It is not Authoritative State.");
      assert.equal(stored, "msg_stream_preview|" + width * 256 + "|t|complete|2");
      assert.equal(append_us.length, 6);
      console.log(JSON.stringify({ version, width, peak_rss_bytes, append_us, real, user, system, stored }));
    }
  }
} finally {
  await stopStoryOSServer(server.server);
}
```

Run each group in a new database. Use the same order of versions for each response length. To compare ownership alone, replace `final` with `borrow` and use its Worker.

```sh
for group in 1 2 3
do
  scripts/dev-postgres.sh with node target/2433-worker.mjs original final final original
done
```
