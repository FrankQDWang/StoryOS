//! The stream sink of one exchange. It commits Model Stream Events in order, and a contended
//! commit keeps them for the next commit in place of a stop.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::{Duration, Instant};

use storyos_core::NativeStreamItem;

use crate::diagnostics::RunReference;
use crate::model_gateway_ports::{
    CommittedCancellation, ContractFaultObserver, ContractFaultPoint, DispatchClaim, GatewayClock,
    ModelDispatchStore, ModelStreamSink, ResponseReference, StreamControl, StreamStop,
};
use crate::{
    ClaimedAgentRun, CompleteAgentRunError, DiagnosticField, DiagnosticId, ElapsedMicros, SqlState,
};

/// The transactions of one commit before the sink defers its events to the next commit.
const COMMIT_ATTEMPTS: u32 = 3;
/// The first retry delay. Each later retry doubles it, and a jitter adds less than one more.
const RETRY_DELAY: Duration = Duration::from_millis(/*millis*/ 20);
/// The consecutive deferred commits that the stream continues through. The next one stops it.
const DEFERRED_COMMITS: u64 = 4;

pub(crate) struct GatewaySink<'a, S, O, C> {
    store: &'a S,
    observer: &'a O,
    clock: &'a C,
    claim: &'a ClaimedAgentRun,
    dispatch: &'a DispatchClaim,
    cancellation: Option<CommittedCancellation>,
    /// A deferred batch must survive the return to the caller.
    pending: Vec<NativeStreamItem>,
    pending_reference: Option<ResponseReference>,
    deferred: u64,
}

impl<'a, S: ModelDispatchStore, O: ContractFaultObserver, C: GatewayClock>
    GatewaySink<'a, S, O, C>
{
    pub(crate) fn new(
        store: &'a S,
        observer: &'a O,
        clock: &'a C,
        claim: &'a ClaimedAgentRun,
        dispatch: &'a DispatchClaim,
    ) -> Self {
        Self {
            store,
            observer,
            clock,
            claim,
            dispatch,
            cancellation: None,
            pending: Vec::new(),
            pending_reference: None,
            deferred: 0,
        }
    }

    /// Commits the deferred events after the exchange, before its observation is recorded.
    /// Returns the cancellation that stopped the stream, if any.
    pub(crate) async fn finish(mut self) -> Option<CommittedCancellation> {
        if self.pending.is_empty() && self.pending_reference.is_none() {
            return self.cancellation;
        }
        match self
            .try_commit(&self.pending, self.pending_reference.as_ref())
            .await
        {
            Ok(None) => {
                self.observer
                    .reached(ContractFaultPoint::StreamCommitted)
                    .await;
            }
            Ok(Some(StreamStop::StaleFence)) => {}
            Ok(Some(StreamStop::Cancelled(cancellation))) => self.cancellation = Some(cancellation),
            Err((error, elapsed)) => append_failed(self.claim, self.dispatch, &error, elapsed),
        }
        self.cancellation
    }

    async fn commit(
        &mut self,
        events: &[NativeStreamItem],
        reference: Option<&ResponseReference>,
    ) -> StreamControl {
        // The caller keeps the batch through immediate retries. The store needs
        // one ordered slice when earlier events also wait for a commit.
        let batch = if self.pending.is_empty() {
            events
        } else {
            self.pending.extend_from_slice(events);
            &self.pending
        };
        let result = self
            .try_commit(batch, reference.or(self.pending_reference.as_ref()))
            .await;
        let stop = match result {
            Ok(None) => {
                self.pending.clear();
                self.pending_reference = None;
                self.deferred = 0;
                self.observer
                    .reached(ContractFaultPoint::StreamCommitted)
                    .await;
                return StreamControl::Continue;
            }
            Err((error @ CompleteAgentRunError::Contended(_), elapsed))
                if self.deferred < DEFERRED_COMMITS =>
            {
                if self.pending.is_empty() {
                    self.pending.extend_from_slice(events);
                }
                if let Some(reference) = reference {
                    self.pending_reference = Some(reference.clone());
                }
                self.deferred += 1;
                tracing::warn!(
                    run_id = DiagnosticId(&self.claim.run_id).diagnostic(),
                    model_attempt_id = RunReference::Dispatched(self.dispatch).diagnostic(),
                    elapsed_us = ElapsedMicros(elapsed).diagnostic(),
                    reason = error.diagnostic(),
                    sql_state = SqlState(&error).diagnostic(),
                    "Model Stream Event append deferred"
                );
                return StreamControl::Continue;
            }
            Ok(Some(stop)) => Some(stop),
            Err((error, elapsed)) => {
                append_failed(self.claim, self.dispatch, &error, elapsed);
                None
            }
        };
        if let Some(StreamStop::Cancelled(cancellation)) = stop {
            self.cancellation = Some(cancellation);
        }
        // A stopped exchange commits nothing more.
        self.pending.clear();
        self.pending_reference = None;
        StreamControl::Stop
    }

    /// Measure the immediate attempts and the waits between them as one commit.
    /// A later commit of deferred events starts its own interval.
    async fn try_commit(
        &self,
        events: &[NativeStreamItem],
        reference: Option<&ResponseReference>,
    ) -> Result<Option<StreamStop>, (CompleteAgentRunError, Duration)> {
        let started = Instant::now();
        let mut attempt = 1;
        loop {
            match self
                .store
                .append_model_stream_events(self.claim, self.dispatch, events, reference)
                .await
            {
                Err(CompleteAgentRunError::Contended(_)) if attempt < COMMIT_ATTEMPTS => {
                    self.clock.wait(self.retry_delay(attempt)).await;
                    attempt += 1;
                }
                result => return result.map_err(|error| (error, started.elapsed())),
            }
        }
    }

    /// The jitter comes from the Run and the attempt, so that two Workers do not retry in step.
    fn retry_delay(&self, attempt: u32) -> Duration {
        let mut hasher = DefaultHasher::new();
        (&self.claim.run_id, &self.dispatch.model_attempt_id, attempt).hash(&mut hasher);
        let jitter = u32::try_from(hasher.finish() % 1024).unwrap_or_default();
        RETRY_DELAY * 2_u32.pow(attempt - 1) + RETRY_DELAY * jitter / 1024
    }
}

impl<S: ModelDispatchStore, O: ContractFaultObserver, C: GatewayClock> ModelStreamSink
    for GatewaySink<'_, S, O, C>
{
    async fn append(&mut self, events: &[NativeStreamItem]) -> StreamControl {
        self.commit(events, /*reference*/ None).await
    }

    async fn retain_reference(&mut self, reference: &ResponseReference) -> StreamControl {
        self.commit(&[], Some(reference)).await
    }
}

fn append_failed(
    claim: &ClaimedAgentRun,
    dispatch: &DispatchClaim,
    error: &CompleteAgentRunError,
    elapsed: Duration,
) {
    tracing::warn!(
        run_id = DiagnosticId(&claim.run_id).diagnostic(),
        model_attempt_id = RunReference::Dispatched(dispatch).diagnostic(),
        elapsed_us = ElapsedMicros(elapsed).diagnostic(),
        reason = error.diagnostic(),
        sql_state = SqlState(error).diagnostic(),
        "Model Stream Event append failed"
    );
}

#[cfg(test)]
#[path = "model_stream_commit_tests.rs"]
mod tests;
