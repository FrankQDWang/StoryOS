//! The StoryOS Worker loop. Composition roots supply the store, the adapter, and the observer.

use std::future::Future;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;

use storyos_application::{
    AgentRunWorkStore, ClaimedAgentRun, ClaimedArchiveExport, ClaimedExportWork,
    ClaimedPassageIndex, ClaimedReadableExport, CompleteAgentRun, CompleteAgentRunError,
    CompleteArchiveExport, CompleteArchiveExportError, CompleteReadableExport,
    CompleteReadableExportError, ContractFaultObserver, DiagnosticField, DiagnosticId,
    ElapsedMicros, EmbeddingProviderAdapter, ExportWorkStore, GatewayClock, MemoryWorkOutcome,
    MemoryWorkScheduleStore, ModelDispatchStore, ModelProviderAdapter, PassageIndexStep,
    PassageIndexWorkStore, ProjectReadError, SqlState, ToolDestinationAdapter, ToolDispatchStore,
    claim_next_agent_run, claim_next_export_work, claim_next_passage_index_work,
    complete_agent_run_with_destinations, complete_archive_export, complete_readable_export,
    step_passage_index_work,
};

const ATTEMPTS: u64 = 4;
const SERIALIZATION_FAILURE: &str = "40001";

/// Combined persistence port for the packaged Worker loop. The index work store has the embedding
/// dispatch store.
pub trait WorkerStore:
    ExportWorkStore
    + AgentRunWorkStore
    + ModelDispatchStore
    + ToolDispatchStore
    + MemoryWorkScheduleStore
    + PassageIndexWorkStore
{
}

impl<T> WorkerStore for T where
    T: ExportWorkStore
        + AgentRunWorkStore
        + ModelDispatchStore
        + ToolDispatchStore
        + MemoryWorkScheduleStore
        + PassageIndexWorkStore
{
}

/// The destination side of the Worker loop: one Model Provider Adapter, its fault observer, the
/// Tool destination of the ToolDispatch phase, and the embedding adapter (ADR 0095).
pub struct ModelDestination<A, O, T, E> {
    pub adapter: A,
    pub observer: O,
    pub tools: T,
    pub embeddings: E,
}

/// The lease of a readable export claim: the `STORYOS_EXPORT_LEASE_TTL_SECS` setting, or 30
/// seconds.
pub fn readable_export_lease_ttl(seconds: Option<u64>) -> Duration {
    Duration::from_secs(seconds.unwrap_or(/*default*/ 30))
}

/// The longest wait of an idle Worker (ADR 0112). The turn after it finds work that
/// becomes due with time, and work whose Wake Notification was lost.
const IDLE_LIMIT: Duration = Duration::from_secs(30);

/// Runs the Worker loop. `wake` gives the signals of the listener connection of the process: a
/// Wake Notification on `storyos_work` or a completed `LISTEN`. The loop does not need a signal:
/// with none, it turns each 30 seconds.
pub async fn run<
    A: ModelProviderAdapter,
    O: ContractFaultObserver,
    T: ToolDestinationAdapter,
    E: EmbeddingProviderAdapter,
    W,
>(
    store: impl WorkerStore,
    destination: ModelDestination<A, O, T, E>,
    wake: mpsc::Receiver<W>,
) {
    turns(&store, &destination, wake).await
}

/// The turns of the loop. Each turn claims the next work and does its next step. After a turn
/// that did work, the next turn starts at once. After a turn that did no work, the loop waits by
/// `idle_wait`. A failed claim is a turn that did no work.
async fn turns<
    A: ModelProviderAdapter,
    O: ContractFaultObserver,
    T: ToolDestinationAdapter,
    E: EmbeddingProviderAdapter,
    W,
>(
    store: &impl WorkerStore,
    destination: &ModelDestination<A, O, T, E>,
    mut wake: mpsc::Receiver<W>,
) {
    let mut index = None;
    loop {
        if !step(store, destination, &mut index).await {
            idle_wait(&mut wake).await;
        }
    }
}

/// Waits for the first of a signal and `IDLE_LIMIT`. A signal that arrived during the turn is in
/// the channel, so the wait ends at once. The signals that are in the channel give one turn
/// together. A closed channel leaves the limit only.
async fn idle_wait<W>(wake: &mut mpsc::Receiver<W>) {
    let signal = async {
        if wake.recv().await.is_none() {
            std::future::pending::<()>().await;
        }
        while wake.try_recv().is_ok() {}
    };
    let _signal_or_limit = tokio::time::timeout(IDLE_LIMIT, signal).await;
}

pub async fn run_once<
    A: ModelProviderAdapter,
    O: ContractFaultObserver,
    T: ToolDestinationAdapter,
    E: EmbeddingProviderAdapter,
>(
    store: &impl WorkerStore,
    destination: &ModelDestination<A, O, T, E>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    match claim_next_work::<A>(store, Retry::SerializationFailure).await? {
        NextWork::Export(ClaimedExportWork::Readable(claim)) => {
            readable_export_claim(store, &claim, Retry::SerializationFailure).await?;
            Ok(())
        }
        NextWork::Export(ClaimedExportWork::Archive(claim)) => {
            archive_export_claim(store, &claim, Retry::SerializationFailure).await?;
            Ok(())
        }
        NextWork::AgentRun(claim) => {
            match agent_run_claim(store, destination, &claim, Retry::SerializationFailure).await {
                Ok(_) | Err(CompleteAgentRunError::StaleFence) => Ok(()),
                Err(error) => Err(error.into()),
            }
        }
        NextWork::MemoryWork => Ok(()),
        NextWork::None => {
            let mut index = None;
            passage_index_step(store, &destination.embeddings, &mut index).await?;
            while index.is_some() {
                passage_index_step(store, &destination.embeddings, &mut index).await?;
            }
            Ok(())
        }
    }
}

/// The work that one claim of the loop gets. The claim order is export work, then a Run, then a
/// due schedule row of background Memory work. The index work comes after each of them.
enum NextWork {
    Export(ClaimedExportWork),
    AgentRun(ClaimedAgentRun),
    MemoryWork,
    None,
}

/// Claims the next work in the claim order. With `Retry::SerializationFailure`, each claim runs
/// again after a serialization failure.
async fn claim_next_work<A: ModelProviderAdapter>(
    store: &impl WorkerStore,
    retry: Retry,
) -> Result<NextWork, ProjectReadError> {
    let export = || claim_next_export_work(store);
    if let Some(claim) = claim_with("claim_next_export_work", retry, export).await? {
        return Ok(NextWork::Export(claim));
    }
    let run = || claim_next_agent_run(store, A::ADAPTERS);
    if let Some(claim) = claim_with("claim_next_agent_run", retry, run).await? {
        return Ok(NextWork::AgentRun(claim));
    }
    let memory = || memory_work_claim(store);
    Ok(if claim_with("memory_work_claim", retry, memory).await? {
        NextWork::MemoryWork
    } else {
        NextWork::None
    })
}

/// Runs one claim, and with `Retry::SerializationFailure` again after a serialization failure.
/// With `Retry::EachFailure` the claim runs one time: the loop claims again in its next turn.
async fn claim_with<T, F>(
    operation: &'static str,
    retry: Retry,
    mut claim: impl FnMut() -> F,
) -> Result<T, ProjectReadError>
where
    F: Future<Output = Result<T, ProjectReadError>>,
{
    let mut attempt = 1;
    loop {
        let started = Instant::now();
        let error = match claim().await {
            Ok(claimed) => return Ok(claimed),
            Err(error) => error,
        };
        tracing::warn!(
            operation = operation.diagnostic(),
            attempt = attempt.diagnostic(),
            elapsed_us = ElapsedMicros(started.elapsed()).diagnostic(),
            reason = error.diagnostic(),
            sql_state = SqlState(&error).diagnostic(),
            "Worker claim failed"
        );
        if matches!(retry, Retry::EachFailure)
            || attempt == ATTEMPTS
            || SqlState(&error).diagnostic().as_deref() != Some(SERIALIZATION_FAILURE)
        {
            return Err(error);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        attempt += 1;
    }
}

pub async fn claim_only<A: ModelProviderAdapter, E: EmbeddingProviderAdapter>(
    store: &impl WorkerStore,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if let NextWork::None = claim_next_work::<A>(store, Retry::EachFailure).await? {
        claim_index::<E>(store).await?;
    }
    Ok(())
}

async fn step<
    A: ModelProviderAdapter,
    O: ContractFaultObserver,
    T: ToolDestinationAdapter,
    E: EmbeddingProviderAdapter,
>(
    store: &impl WorkerStore,
    destination: &ModelDestination<A, O, T, E>,
    index: &mut Option<ClaimedPassageIndex>,
) -> bool {
    match claim_next_work::<A>(store, Retry::EachFailure).await {
        Ok(NextWork::Export(ClaimedExportWork::Readable(claim))) => matches!(
            readable_export_claim(store, &claim, Retry::EachFailure).await,
            Ok(_) | Err(CompleteReadableExportError::StaleFence)
        ),
        Ok(NextWork::Export(ClaimedExportWork::Archive(claim))) => matches!(
            archive_export_claim(store, &claim, Retry::EachFailure).await,
            Ok(_) | Err(CompleteArchiveExportError::StaleFence)
        ),
        Ok(NextWork::AgentRun(claim)) => matches!(
            agent_run_claim(store, destination, &claim, Retry::EachFailure).await,
            Ok(_) | Err(CompleteAgentRunError::StaleFence)
        ),
        Ok(NextWork::MemoryWork) => true,
        Ok(NextWork::None) => passage_index_step(store, &destination.embeddings, index)
            .await
            .unwrap_or(false),
        Err(_) => false,
    }
}

async fn claim_index<E: EmbeddingProviderAdapter>(
    store: &impl WorkerStore,
) -> Result<Option<ClaimedPassageIndex>, ProjectReadError> {
    claim_with("claim_next_passage_index_work", Retry::EachFailure, || {
        claim_next_passage_index_work(store, E::REGISTRATIONS)
    })
    .await
}

/// The index work comes after each other claim, also after a schedule row of background Memory
/// work (ADR 0095). The step does the next step of the held claim, or it claims the next
/// work and does its first step. The claim stays held while its steps write rows, so each turn of
/// the loop sends at most one embedding request, and the next turn claims the other work first.
/// Returns whether it did a step.
async fn passage_index_step<E: EmbeddingProviderAdapter>(
    store: &impl WorkerStore,
    embeddings: &E,
    held: &mut Option<ClaimedPassageIndex>,
) -> Result<bool, ProjectReadError> {
    let claim = match held.take() {
        Some(claim) => claim,
        None => match claim_index::<E>(store).await? {
            Some(claim) => claim,
            None => return Ok(false),
        },
    };
    let started = Instant::now();
    let step = step_passage_index_work(store, embeddings, E::REGISTRATIONS, &claim)
        .await
        .inspect_err(|error| {
            tracing::warn!(
                project_id = claim.project_scope.project_id.diagnostic(),
                elapsed_us = ElapsedMicros(started.elapsed()).diagnostic(),
                reason = error.diagnostic(),
                sql_state = SqlState(error).diagnostic(),
                "Worker index step failed"
            );
        })?;
    if step == PassageIndexStep::Written {
        *held = Some(claim);
    }
    Ok(true)
}

/// Claims one due schedule row of background Memory work after the AgentRun claim found no Run
/// (ADR 0094). The step asks for a due row first, so that an idle step makes no claim
/// span. `true`: a row was claimed.
async fn memory_work_claim(store: &impl WorkerStore) -> Result<bool, ProjectReadError> {
    if !store.memory_work_due().await? {
        return Ok(false);
    }
    memory_work_claim_span(store).await
}

/// The claim span of one schedule row (ADR 0047). The store decides and starts the capture or the
/// pass in the transaction of the claim, so the span has no completion attempt and no fence token.
#[tracing::instrument(skip_all, fields(
    project_id = tracing::field::Empty,
    kind = tracing::field::Empty,
    run_id = tracing::field::Empty,
    outcome = tracing::field::Empty,
))]
async fn memory_work_claim_span(store: &impl WorkerStore) -> Result<bool, ProjectReadError> {
    let claimed = match store.claim_due_memory_work().await {
        Ok(Some(claimed)) => claimed,
        Ok(None) => {
            tracing::Span::current().record("outcome", "no_due_row");
            return Ok(false);
        }
        Err(error) => {
            tracing::Span::current().record("outcome", error.diagnostic());
            return Err(error);
        }
    };
    tracing::Span::current().record("project_id", claimed.project_scope.project_id.diagnostic());
    tracing::Span::current().record("kind", claimed.source.kind().diagnostic());
    let run_id = match &claimed.outcome {
        MemoryWorkOutcome::Started(started) => Some(&started.run_id),
        MemoryWorkOutcome::PassStarted(started) => Some(&started.run_id),
        MemoryWorkOutcome::IntentPassStarted(started) => Some(&started.run_id),
        MemoryWorkOutcome::Skipped(_)
        | MemoryWorkOutcome::PassSkipped(_)
        | MemoryWorkOutcome::ChapterSkipped(_)
        | MemoryWorkOutcome::IntentPassSkipped(_) => None,
    };
    if let Some(run_id) = run_id {
        tracing::Span::current().record("run_id", DiagnosticId(run_id).diagnostic());
    }
    tracing::Span::current().record("outcome", claimed.outcome.diagnostic());
    Ok(true)
}

#[tracing::instrument(skip_all, fields(
    project_id = claim.project_scope.project_id.diagnostic(),
    export_id = DiagnosticId(&claim.export_id).diagnostic(),
    fence_token = claim.fence_token.diagnostic(),
    attempt = tracing::field::Empty,
    elapsed_us = tracing::field::Empty,
    outcome = tracing::field::Empty,
))]
async fn readable_export_claim(
    store: &impl WorkerStore,
    claim: &ClaimedReadableExport,
    policy: Retry,
) -> Result<CompleteReadableExport, CompleteReadableExportError> {
    retry(
        policy,
        || complete_readable_export(store, claim),
        |error| matches!(error, CompleteReadableExportError::StaleFence),
    )
    .await
}

#[tracing::instrument(skip_all, fields(
    project_id = claim.project_scope.project_id.diagnostic(),
    export_id = DiagnosticId(&claim.export_id).diagnostic(),
    fence_token = claim.fence_token.diagnostic(),
    attempt = tracing::field::Empty,
    elapsed_us = tracing::field::Empty,
    outcome = tracing::field::Empty,
))]
async fn archive_export_claim(
    store: &impl WorkerStore,
    claim: &ClaimedArchiveExport,
    policy: Retry,
) -> Result<CompleteArchiveExport, CompleteArchiveExportError> {
    retry(
        policy,
        || complete_archive_export(store, claim),
        |error| matches!(error, CompleteArchiveExportError::StaleFence),
    )
    .await
}

#[tracing::instrument(skip_all, fields(
    project_id = claim.project_scope.project_id.diagnostic(),
    run_id = DiagnosticId(&claim.run_id).diagnostic(),
    fence_token = claim.fence_token.diagnostic(),
    attempt = tracing::field::Empty,
    elapsed_us = tracing::field::Empty,
    outcome = tracing::field::Empty,
))]
async fn agent_run_claim<
    A: ModelProviderAdapter,
    O: ContractFaultObserver,
    T: ToolDestinationAdapter,
    E: EmbeddingProviderAdapter,
>(
    store: &impl WorkerStore,
    destination: &ModelDestination<A, O, T, E>,
    claim: &ClaimedAgentRun,
    policy: Retry,
) -> Result<CompleteAgentRun, CompleteAgentRunError> {
    retry(
        policy,
        || {
            complete_agent_run_with_destinations(
                store,
                &destination.adapter,
                &destination.tools,
                &destination.embeddings,
                &destination.observer,
                &RuntimeClock,
                claim,
            )
        },
        |error| matches!(error, CompleteAgentRunError::StaleFence),
    )
    .await
}

/// The Model Gateway waits on the runtime timer.
struct RuntimeClock;

impl GatewayClock for RuntimeClock {
    async fn wait(&self, delay: Duration) {
        tokio::time::sleep(delay).await;
    }
}

/// The failed completions that the Worker runs again, for at most `ATTEMPTS` attempts.
#[derive(Clone, Copy)]
enum Retry {
    /// The loop runs each failed completion again.
    EachFailure,
    /// `run_once` runs only a serialization failure again, so that it settles a contended claim as
    /// the loop does.
    SerializationFailure,
}

/// Runs the completion until it succeeds, the fence is stale, or the policy stops the attempts.
/// Records the attempt and the outcome on the current claim span.
async fn retry<T, E, F>(
    policy: Retry,
    mut complete: impl FnMut() -> F,
    stale: impl Fn(&E) -> bool,
) -> Result<T, E>
where
    T: DiagnosticField,
    E: DiagnosticField + std::error::Error + 'static,
    F: Future<Output = Result<T, E>>,
{
    let started = Instant::now();
    let mut attempt = 1;
    loop {
        tracing::Span::current().record("attempt", attempt.diagnostic());
        let attempt_start = Instant::now();
        let result = complete().await;
        match &result {
            Ok(completed) => {
                tracing::Span::current().record("outcome", completed.diagnostic());
            }
            Err(error) => {
                if !stale(error) {
                    tracing::warn!(
                        attempt = attempt.diagnostic(),
                        elapsed_us = ElapsedMicros(attempt_start.elapsed()).diagnostic(),
                        reason = error.diagnostic(),
                        sql_state = SqlState(error).diagnostic(),
                        "Worker attempt failed"
                    );
                    let retry = matches!(policy, Retry::EachFailure)
                        || SqlState(error).diagnostic().as_deref() == Some(SERIALIZATION_FAILURE);
                    if attempt < ATTEMPTS && retry {
                        attempt += 1;
                        continue;
                    }
                }
                tracing::Span::current().record("outcome", error.diagnostic());
            }
        }
        tracing::Span::current()
            .record("elapsed_us", ElapsedMicros(started.elapsed()).diagnostic());
        return result;
    }
}

#[cfg(test)]
#[path = "run_once_tests.rs"]
mod tests;
