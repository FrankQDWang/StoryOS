use std::collections::VecDeque;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::AtomicBool;

use tokio::time::Instant;

use super::*;
use crate::tests::{HOST, bound_config};

const WORKS: &str =
    include_str!("../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json");
const SUBRUN: &str =
    include_str!("../../../generated/golden-wire/storyos-public-release-1/get-subrun.json");
const PROJECT_ID: &str = "018f0000-0000-7001-8000-000000000002";
const RUN_ID: &str = "018f0000-0000-7001-8000-000000000a34";
const SUBRUN_ID: &str = "018f0000-0000-7001-8000-000000000b51";
const ORIGIN: &str = "http://127.0.0.1:3000";

fn answer(status: contracts::AgentRunStatus) -> contracts::GetAgentRunResponse {
    let mut answer: contracts::GetAgentRunResponse =
        serde_json::from_str(WORKS).expect("the Run read fixture decodes");
    answer.status = status;
    answer
}

fn preview(text: &str) -> contracts::GetAgentRunResponse {
    let mut run = answer(contracts::AgentRunStatus::Claimed);
    run.run_preview = Some(contracts::RunPreviewInspect {
        answer_text: Some(text.to_owned()),
        change_texts: None,
        work_notes: None,
    });
    run
}

/// A Run that shows one Subrun with `state`.
fn with_subrun(
    status: contracts::AgentRunStatus,
    state: contracts::SubrunStateInspect,
) -> contracts::GetAgentRunResponse {
    let mut run = answer(status);
    run.timeline = Some(vec![contracts::RunTimelineItemInspect::Subrun {
        subrun: contracts::SubrunEntryInspect {
            subrun_id: SUBRUN_ID.to_owned(),
            title: "A Subrun".to_owned(),
            state,
            stop_reason: None,
        },
    }]);
    run
}

fn subrun(step_count: u32) -> contracts::GetSubrunResponse {
    let mut subrun: contracts::GetSubrunResponse =
        serde_json::from_str(SUBRUN).expect("the Subrun read fixture decodes");
    subrun.subrun_id = SUBRUN_ID.to_owned();
    subrun.step_count = step_count;
    subrun
}

/// `answer` with another correlation ID.
fn correlated<T: Clone>(answer: &T, correlation_id: impl FnOnce(&mut T) -> &mut String) -> T {
    let mut answer = answer.clone();
    *correlation_id(&mut answer) = "018f0000-0000-7001-8000-0000000000ff".to_owned();
    answer
}

/// A Run read that gives its scripted answers, and a Subrun read that gives its scripted Subrun
/// answers, each after `delay`. It records the second at which each Run read starts and how many
/// watches the Server holds at that time. Its admission passes while `admits` holds.
struct ScriptedRead {
    admits: Arc<AtomicBool>,
    answers: VecDeque<Result<contracts::GetAgentRunResponse, ApiError>>,
    subruns: VecDeque<contracts::GetSubrunResponse>,
    delay: Duration,
    reads: Arc<StdMutex<Vec<(u64, usize)>>>,
    watches: Arc<RunWatches>,
    origin: Instant,
}

impl RunRead for ScriptedRead {
    fn admit(&mut self) -> Result<(), ApiError> {
        if self.admits.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err(authentication_required())
        }
    }

    async fn read(&mut self) -> Result<contracts::GetAgentRunResponse, ApiError> {
        let read = (self.origin.elapsed().as_secs(), self.watches.open_count());
        self.reads.lock().expect("read record").push(read);
        tokio::time::sleep(self.delay).await;
        self.answers.pop_front().expect("a scripted answer")
    }

    async fn read_subrun(
        &mut self,
        subrun_id: &str,
    ) -> Result<contracts::GetSubrunResponse, ApiError> {
        assert_eq!(subrun_id, SUBRUN_ID);
        tokio::time::sleep(self.delay).await;
        Ok(self.subruns.pop_front().expect("a scripted Subrun answer"))
    }
}

/// The records of one watch: the reads, the ends, and the open watches of the Server, with the
/// admission of its source.
struct Record {
    /// The start of the open.
    origin: Instant,
    admits: Arc<AtomicBool>,
    reads: Arc<StdMutex<Vec<(u64, usize)>>>,
    ends: Arc<StdMutex<Vec<WatchEnd>>>,
    watches: Arc<RunWatches>,
}

impl Record {
    fn reads(&self) -> Vec<(u64, usize)> {
        self.reads.lock().expect("read record").clone()
    }

    fn ends(&self) -> Vec<WatchEnd> {
        std::mem::take(&mut *self.ends.lock().expect("end record"))
    }
}

impl RunWatches {
    fn open_count(&self) -> usize {
        self.open.lock().expect("run watches").len()
    }
}

/// Opens a watch whose reads give `answers`: the first answer is the read of the open. With no
/// `end_record`, the end goes into the record of the test.
async fn open(
    answers: Vec<Result<contracts::GetAgentRunResponse, ApiError>>,
    delay: Duration,
    end_record: Option<EndRecord>,
) -> (Result<Events<ScriptedRead>, ApiError>, Record) {
    let watches = Arc::new(RunWatches::default());
    open_in(&watches, answers, Vec::new(), delay, end_record).await
}

/// `open` in the watches `watches`, with the Subrun answers `subruns`.
async fn open_in(
    watches: &Arc<RunWatches>,
    answers: Vec<Result<contracts::GetAgentRunResponse, ApiError>>,
    subruns: Vec<contracts::GetSubrunResponse>,
    delay: Duration,
    end_record: Option<EndRecord>,
) -> (Result<Events<ScriptedRead>, ApiError>, Record) {
    let admission = Admission::Passes;
    open_with(watches, admission, answers, subruns, delay, end_record).await
}

/// The admission of the source at the open.
enum Admission {
    Passes,
    Refused,
}

/// `open_in` with the admission `admission` at the open.
async fn open_with(
    watches: &Arc<RunWatches>,
    admission: Admission,
    answers: Vec<Result<contracts::GetAgentRunResponse, ApiError>>,
    subruns: Vec<contracts::GetSubrunResponse>,
    delay: Duration,
    end_record: Option<EndRecord>,
) -> (Result<Events<ScriptedRead>, ApiError>, Record) {
    let admits = match admission {
        Admission::Passes => true,
        Admission::Refused => false,
    };
    let record = Record {
        origin: Instant::now(),
        admits: Arc::new(AtomicBool::new(admits)),
        reads: Arc::default(),
        ends: Arc::default(),
        watches: Arc::clone(watches),
    };
    let source = ScriptedRead {
        admits: Arc::clone(&record.admits),
        answers: answers.into(),
        subruns: subruns.into(),
        delay,
        reads: Arc::clone(&record.reads),
        watches: Arc::clone(watches),
        origin: record.origin,
    };
    let ends = Arc::clone(&record.ends);
    let end_record = end_record.unwrap_or_else(|| {
        Box::new(move |end: &WatchEnd| ends.lock().expect("end record").push(end.clone()))
    });
    let events = Watch::open(source, watches, end_record)
        .await
        .map(Events::new);
    (events, record)
}

/// The next event that the response body takes, or `None` at the end of the response.
async fn next(
    events: &mut Events<ScriptedRead>,
) -> Option<(SendTime, contracts::GetAgentRunResponse)> {
    use futures_core::Stream;
    std::future::poll_fn(|context| Pin::new(&mut *events).poll_next(context))
        .await
        .map(|event| decode(&event.expect("an event")))
}

/// The send time of the comment line and the answer of the data line of one event.
fn decode(event: &Bytes) -> (SendTime, contracts::GetAgentRunResponse) {
    let text = std::str::from_utf8(event).expect("an event is UTF-8");
    let (comment, rest) = text.split_once('\n').expect("a comment line first");
    let sent_at = comment.strip_prefix(": ").expect("a comment line");
    let data = rest
        .strip_prefix("data: ")
        .and_then(|data| data.strip_suffix("\n\n"))
        .expect("one data line ends the event");
    (
        SendTime(sent_at.to_owned()),
        serde_json::from_str(data).expect("the data is a Run read answer"),
    )
}

/// Each event of the response until its end.
async fn all(events: &mut Events<ScriptedRead>) -> Vec<(SendTime, contracts::GetAgentRunResponse)> {
    let mut all = Vec::new();
    while let Some(event) = next(events).await {
        all.push(event);
    }
    all
}

/// One read for each answer.
fn oks(
    answers: &[&contracts::GetAgentRunResponse],
) -> Vec<Result<contracts::GetAgentRunResponse, ApiError>> {
    answers.iter().map(|answer| Ok((*answer).clone())).collect()
}

fn opened(events: Result<Events<ScriptedRead>, ApiError>) -> Events<ScriptedRead> {
    events.ok().expect("the watch opens")
}

fn answers(
    events: &[(SendTime, contracts::GetAgentRunResponse)],
) -> Vec<&contracts::GetAgentRunResponse> {
    events.iter().map(|(_, answer)| answer).collect()
}

fn ended(outcome: WatchOutcome, events: &[(SendTime, contracts::GetAgentRunResponse)]) -> WatchEnd {
    WatchEnd {
        outcome,
        events: events.len() as u64,
        last_sent_at: events.last().map(|(sent_at, _)| sent_at.clone()),
    }
}

// ADR 0113: the open reads the Run one time. A second read would take a scripted answer
// that is absent, and the test would fail.
#[tokio::test(start_paused = true)]
async fn a_run_that_works_no_more_at_the_open_gives_one_event_and_the_end() {
    let settled = answer(contracts::AgentRunStatus::Completed);
    let (events, record) = open(oks(&[&settled]), Duration::ZERO, None).await;
    let sent = all(&mut opened(events)).await;
    assert_eq!(answers(&sent), [&settled]);
    // The Server holds the watch during the read of the open, and releases it at the end.
    assert_eq!(record.reads(), [(0, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
    assert_eq!(record.watches.open_count(), 0);
}

/// Each read takes 2 seconds. The first event comes at the end of the read of the open, with its
/// answer, and the next read is the quiet read 15 seconds after that event.
#[tokio::test(start_paused = true)]
async fn a_run_that_works_at_the_open_gives_the_answer_of_that_read_as_the_first_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let (events, record) = open(oks(&[&works, &settled]), Duration::from_secs(2), None).await;
    let mut events = opened(events);
    let first = next(&mut events).await.map(|(_, answer)| answer);
    assert_eq!((first, record.reads()), (Some(works), vec![(0, 1)]));
    let sent = all(&mut events).await;
    assert_eq!(answers(&sent), [&settled]);
    assert_eq!(record.reads(), [(0, 1), (17, 1)]);
}

/// ADR 0113: the admission comes before the registration and the read of the open.
#[tokio::test(start_paused = true)]
async fn a_refused_admission_at_the_open_registers_no_watch_and_reads_nothing() {
    let watches = Arc::new(RunWatches::default());
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open_with(
        &watches,
        Admission::Refused,
        oks(&[&works]),
        Vec::new(),
        Duration::ZERO,
        None,
    )
    .await;
    assert_eq!(
        events.err().map(problem_of),
        Some(problem_of(authentication_required()))
    );
    assert_eq!(record.reads(), []);
    assert_eq!(record.ends(), []);
    assert_eq!(watches.next_id.load(Ordering::SeqCst), 0);
}

#[tokio::test(start_paused = true)]
async fn a_refused_open_releases_the_watch_and_records_no_end() {
    let (events, record) = open(vec![Err(authentication_required())], Duration::ZERO, None).await;
    assert_eq!(
        events.err().map(problem_of),
        Some(problem_of(authentication_required()))
    );
    assert_eq!(record.reads(), [(0, 1)]);
    assert_eq!(record.ends(), []);
    assert_eq!(record.watches.open_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_quiet_watch_reads_again_fifteen_seconds_after_its_last_event() {
    let works = answer(contracts::AgentRunStatus::Claimed);
    let settled = answer(contracts::AgentRunStatus::Completed);
    // Each read takes 2 seconds, so each event comes 2 seconds after the start of its read.
    let (events, record) = open(
        oks(&[&works, &works, &settled]),
        Duration::from_secs(2),
        None,
    )
    .await;
    let sent = all(&mut opened(events)).await;
    assert_eq!(record.reads(), [(0, 1), (17, 1), (34, 1)]);
    assert_eq!(answers(&sent), [&works, &works, &settled]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
}

#[tokio::test(start_paused = true)]
async fn a_slow_response_body_keeps_the_quiet_time_from_the_last_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let (events, record) = open(oks(&[&works, &settled]), Duration::ZERO, None).await;
    let mut events = opened(events);
    let mut sent = vec![next(&mut events).await.expect("the first event")];
    // The body asks for the next event after 20 seconds, so the read starts at once.
    tokio::time::sleep(Duration::from_secs(20)).await;
    sent.extend(all(&mut events).await);
    assert_eq!(record.reads(), [(0, 1), (20, 1)]);
    assert_eq!(answers(&sent), [&works, &settled]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
}

/// The Client Session Binding ends after the read of the open and before the first event.
#[tokio::test(start_paused = true)]
async fn an_admission_that_fails_after_the_read_of_the_open_gives_no_event_and_no_second_read() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open(oks(&[&works, &works]), Duration::ZERO, None).await;
    let mut events = opened(events);
    record.admits.store(false, Ordering::SeqCst);
    let sent = all(&mut events).await;
    assert_eq!(
        answers(&sent),
        Vec::<&contracts::GetAgentRunResponse>::new()
    );
    assert_eq!(record.reads(), [(0, 1)]);
    assert_eq!(
        record.ends(),
        [ended(WatchOutcome::AdmissionRefused, &sent)]
    );
    assert_eq!(record.watches.open_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_refused_read_before_a_later_event_ends_the_response_with_no_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let script = vec![Ok(works.clone()), Err(authentication_required())];
    let (events, record) = open(script, Duration::ZERO, None).await;
    let sent = all(&mut opened(events)).await;
    assert_eq!(answers(&sent), [&works]);
    assert_eq!(record.reads(), [(0, 1), (15, 1)]);
    assert_eq!(
        record.ends(),
        [ended(WatchOutcome::AdmissionRefused, &sent)]
    );
    assert_eq!(record.watches.open_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_closed_response_starts_no_more_read() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open(oks(&[&works; 2]), Duration::ZERO, None).await;
    let mut events = opened(events);
    let sent = vec![next(&mut events).await.expect("the first event")];
    // The time of the next read passes with no request of the body, and then the client closes.
    tokio::time::sleep(Duration::from_secs(20)).await;
    drop(events);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(record.reads(), [(0, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::ClientClosed, &sent)]);
    assert_eq!(record.watches.open_count(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_close_during_a_read_drops_that_read_and_sends_no_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open(oks(&[&works; 2]), Duration::from_secs(2), None).await;
    let mut events = opened(events);
    let sent = vec![next(&mut events).await.expect("the first event")];
    // The next read starts at 17 seconds and takes 2 seconds. The client closes at 18 seconds.
    assert!(
        tokio::time::timeout(Duration::from_secs(16), next(&mut events))
            .await
            .is_err()
    );
    drop(events);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(record.reads(), [(0, 1), (17, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::ClientClosed, &sent)]);
}

/// The second and the answer of each event of `events` until the end of the response. A task
/// gives a signal to each watch of `watches` at each second of `signals`. Each second counts from
/// `start`.
async fn signalled(
    mut events: Events<ScriptedRead>,
    watches: &Arc<RunWatches>,
    signals: &[u64],
    start: Instant,
) -> Vec<(u64, contracts::GetAgentRunResponse)> {
    let (watches, signals) = (Arc::clone(watches), signals.to_vec());
    let signaller = tokio::spawn(async move {
        for second in signals {
            tokio::time::sleep_until(start + Duration::from_secs(second)).await;
            watches.signal_each();
        }
    });
    let mut sent = Vec::new();
    while let Some((_, answer)) = next(&mut events).await {
        sent.push((start.elapsed().as_secs(), answer));
    }
    signaller.abort();
    sent
}

/// A watch of `answers` and `subruns` with no delay, and its events with the signals at `signals`.
async fn watch(
    answers: &[&contracts::GetAgentRunResponse],
    subruns: &[contracts::GetSubrunResponse],
    signals: &[u64],
) -> Vec<(u64, contracts::GetAgentRunResponse)> {
    let watches = Arc::new(RunWatches::default());
    let (events, record) = open_in(
        &watches,
        oks(answers),
        subruns.to_vec(),
        Duration::ZERO,
        None,
    )
    .await;
    signalled(opened(events), &watches, signals, record.origin).await
}

#[tokio::test(start_paused = true)]
async fn a_signal_gives_the_new_preview_at_once_while_the_run_stays_claimed() {
    let queued = answer(contracts::AgentRunStatus::Queued);
    let claimed = answer(contracts::AgentRunStatus::Claimed);
    let progress = preview("Rain");
    let settled = answer(contracts::AgentRunStatus::Completed);
    let sent = watch(&[&queued, &claimed, &progress, &settled], &[], &[5, 10]).await;
    assert_eq!(
        sent,
        [(0, queued), (5, claimed), (10, progress), (25, settled)]
    );
}

/// ADR 0112: the watch is registered before the read of the open, so a write that commits
/// after that read gives an examination. The two signals before the first event give one.
#[tokio::test(start_paused = true)]
async fn a_signal_after_the_read_of_the_open_gives_one_examination() {
    let (queued, claimed) = (
        answer(contracts::AgentRunStatus::Queued),
        answer(contracts::AgentRunStatus::Claimed),
    );
    let settled = answer(contracts::AgentRunStatus::Completed);
    let watches = Arc::new(RunWatches::default());
    let script = oks(&[&queued, &claimed, &settled]);
    let (events, record) = open_in(&watches, script, Vec::new(), Duration::ZERO, None).await;
    watches.signal_each();
    watches.signal_each();
    let sent = signalled(opened(events), &watches, &[], record.origin).await;
    assert_eq!(record.reads(), [(0, 1), (0, 1), (15, 1)]);
    assert_eq!(sent, [(0, queued), (0, claimed), (15, settled)]);
}

/// The examination at 5 seconds sends no event, so the quiet read stays at 15 seconds.
#[tokio::test(start_paused = true)]
async fn a_signal_with_equal_answers_gives_no_event_and_keeps_the_quiet_time() {
    let works = with_subrun(
        contracts::AgentRunStatus::Claimed,
        contracts::SubrunStateInspect::Working,
    );
    let settled = answer(contracts::AgentRunStatus::Completed);
    let sent = watch(&[&works, &works, &settled], &[subrun(1), subrun(1)], &[5]).await;
    assert_eq!(sent, [(0, works), (15, settled)]);
}

/// Each read takes 2 seconds, so the quiet read is due at 17 seconds. The examination of the
/// signal at 16 seconds still works then: the watch stops it and starts the quiet read at 17
/// seconds.
#[tokio::test(start_paused = true)]
async fn the_end_of_the_quiet_time_stops_an_examination_that_works() {
    let works = answer(contracts::AgentRunStatus::Claimed);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let watches = Arc::new(RunWatches::default());
    let (events, record) = open_in(
        &watches,
        oks(&[&works, &works, &settled]),
        Vec::new(),
        Duration::from_secs(2),
        None,
    )
    .await;
    let sent = signalled(opened(events), &watches, &[16], record.origin).await;
    assert_eq!(record.reads(), [(0, 1), (16, 1), (17, 1), (34, 1)]);
    assert_eq!(sent, [(2, works.clone()), (19, works), (36, settled)]);
}

#[tokio::test(start_paused = true)]
async fn a_changed_answer_of_a_working_subrun_gives_one_event() {
    let works = with_subrun(
        contracts::AgentRunStatus::Claimed,
        contracts::SubrunStateInspect::Working,
    );
    let settled = with_subrun(
        contracts::AgentRunStatus::Completed,
        contracts::SubrunStateInspect::Completed,
    );
    let sent = watch(&[&works, &works, &settled], &[subrun(1), subrun(2)], &[5]).await;
    assert_eq!(sent, [(0, works.clone()), (5, works), (20, settled)]);
}

#[tokio::test(start_paused = true)]
async fn answers_that_differ_only_in_their_correlation_id_give_no_event() {
    let works = with_subrun(
        contracts::AgentRunStatus::Claimed,
        contracts::SubrunStateInspect::Working,
    );
    let other = correlated(&works, |run| &mut run.correlation_id);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let subruns = [
        subrun(1),
        correlated(&subrun(1), |subrun| &mut subrun.correlation_id),
    ];
    let sent = watch(&[&works, &other, &settled], &subruns, &[5]).await;
    assert_eq!(sent, [(0, works), (15, settled)]);
}

/// Each read takes 2 seconds. The signals at 6 seconds come during the examination of 5 to 7
/// seconds, and give one examination from 7 to 9 seconds.
#[tokio::test(start_paused = true)]
async fn signals_during_an_examination_give_exactly_one_more_examination() {
    let works = answer(contracts::AgentRunStatus::Claimed);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let watches = Arc::new(RunWatches::default());
    let script = oks(&[&works, &works, &works, &settled]);
    let (events, record) =
        open_in(&watches, script, Vec::new(), Duration::from_secs(2), None).await;
    let sent = signalled(opened(events), &watches, &[5, 6, 6, 6], record.origin).await;
    assert_eq!(record.reads(), [(0, 1), (5, 1), (7, 1), (17, 1)]);
    assert_eq!(sent, [(2, works), (19, settled)]);
}

#[tokio::test(start_paused = true)]
async fn a_completed_listen_gives_an_examination() {
    let (queued, claimed) = (
        answer(contracts::AgentRunStatus::Queued),
        answer(contracts::AgentRunStatus::Claimed),
    );
    let settled = answer(contracts::AgentRunStatus::Completed);
    let watches = Arc::new(RunWatches::default());
    let (signals, receiver) = mpsc::channel(/*buffer*/ 1);
    tokio::spawn(signal_run_watches(Arc::clone(&watches), receiver));
    let script = oks(&[&queued, &claimed, &settled]);
    let (events, record) = open_in(&watches, script, Vec::new(), Duration::ZERO, None).await;
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let at = std::time::SystemTime::now();
        let listened = storyos_adapter_postgres::WakeSignal::ListenCompleted { at };
        signals.send(listened).await.expect("the signal task runs");
    });
    let sent = signalled(opened(events), &watches, &[], record.origin).await;
    assert_eq!(sent, [(0, queued), (5, claimed), (20, settled)]);
}

/// A missed wake must not hide progress until the Run ends.
#[tokio::test(start_paused = true)]
async fn with_no_listener_connection_a_watch_gets_the_event_of_the_quiet_read() {
    let works = preview("Rain");
    let progress = preview("Rain fell.");
    let settled = answer(contracts::AgentRunStatus::Completed);
    let watches = Arc::new(RunWatches::default());
    let (_, closed) = mpsc::channel::<storyos_adapter_postgres::WakeSignal>(/*buffer*/ 1);
    signal_run_watches(Arc::clone(&watches), closed).await;
    let (events, record) = open_in(
        &watches,
        oks(&[&works, &progress, &settled]),
        Vec::new(),
        Duration::ZERO,
        None,
    )
    .await;
    let sent = signalled(opened(events), &watches, &[], record.origin).await;
    assert_eq!(sent, [(0, works), (15, progress), (30, settled)]);
}

/// The signal has no Project, so it reaches the watch of each Project. The watch of the second
/// Project gets no event, and its quiet read stays at 15 seconds after its last event: the time
/// of its events shows nothing of the write for the first Project.
#[tokio::test(start_paused = true)]
async fn a_write_for_the_run_of_one_project_gives_no_event_to_the_watch_of_another_project() {
    let (queued, claimed) = (
        answer(contracts::AgentRunStatus::Queued),
        answer(contracts::AgentRunStatus::Claimed),
    );
    let settled = answer(contracts::AgentRunStatus::Completed);
    let mut other = answer(contracts::AgentRunStatus::Queued);
    other.project_scope.project_id = "018f0000-0000-7001-8000-0000000000aa".to_owned();
    let other_settled = contracts::GetAgentRunResponse {
        status: contracts::AgentRunStatus::Completed,
        ..other.clone()
    };
    let watches = Arc::new(RunWatches::default());
    let first = oks(&[&queued, &claimed, &settled]);
    let (first, record) = open_in(&watches, first, Vec::new(), Duration::ZERO, None).await;
    let second = oks(&[&other, &other, &other_settled]);
    let (second, _) = open_in(&watches, second, Vec::new(), Duration::ZERO, None).await;
    let (shared, start) = (Arc::clone(&watches), record.origin);
    let second = tokio::spawn(async move { signalled(opened(second), &shared, &[], start).await });
    let first = signalled(opened(first), &watches, &[5], start).await;
    let second = second.await.expect("the second watch ends");
    assert_eq!(first, [(0, queued), (5, claimed), (20, settled)]);
    assert_eq!(second, [(0, other), (15, other_settled)]);
}

/// A writer that keeps each diagnostic line.
struct Lines(&'static StdMutex<Vec<u8>>);

impl std::io::Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("lines").extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test(start_paused = true)]
async fn each_outcome_writes_one_diagnostic_line_with_its_count_and_last_send_time() {
    let lines: &'static StdMutex<Vec<u8>> = Box::leak(Box::default());
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_writer(move || Lines(lines))
        .finish();
    let _default = tracing::subscriber::set_default(subscriber);
    let works = answer(contracts::AgentRunStatus::Queued);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let mut refused = oks(&[&works]);
    refused.push(Err(authentication_required()));
    let scripts = [oks(&[&works, &settled]), refused, oks(&[&works])];
    let outcomes = ["settled", "admission_refused", "client_closed"];
    let mut expected = Vec::new();
    for (script, outcome) in scripts.into_iter().zip(outcomes) {
        let record = diagnostic(PROJECT_ID.to_owned(), RUN_ID.to_owned());
        let (events, _) = open(script, Duration::ZERO, Some(record)).await;
        let mut events = opened(events);
        let sent = match outcome {
            "client_closed" => Vec::new(),
            _ => all(&mut events).await,
        };
        drop(events);
        expected.push(serde_json::json!({
            "message": "run watch ended", "project_id": PROJECT_ID, "run_id": RUN_ID,
            "events": sent.len(), "outcome": outcome,
            "last_sent_at": sent.last().map_or("none", |(sent_at, _)| sent_at.0.as_str()),
        }));
    }
    let text = String::from_utf8(lines.lock().expect("lines").clone()).expect("UTF-8 lines");
    let fields: Vec<serde_json::Value> = text
        .lines()
        .map(|line| {
            serde_json::from_str::<serde_json::Value>(line).expect("a JSON line")["fields"].clone()
        })
        .collect();
    assert_eq!(fields, expected);
}

#[test]
fn the_send_time_is_utc_with_milliseconds() {
    let at = |milliseconds| SendTime::at(UNIX_EPOCH + Duration::from_millis(milliseconds));
    assert_eq!(
        [at(0), at(951_782_400_007), at(1_796_386_215_123)],
        [
            SendTime("1970-01-01T00:00:00.000Z".to_owned()),
            SendTime("2000-02-29T00:00:00.007Z".to_owned()),
            SendTime("2026-12-04T12:10:15.123Z".to_owned()),
        ]
    );
}

/// A Decision of an earlier RunStep changes no answer: each status gives the same answer with each
/// one.
#[test]
fn the_server_rule_of_a_run_that_works_no_more_is_the_rule_of_the_page() {
    use contracts::AgentRunStatus::{
        Cancelled, Claimed, Completed, Paused, Queued, Refused, Waiting,
    };
    let decisions = [
        serde_json::json!({"kind": "absent"}),
        serde_json::json!({"kind": "advisory", "decision_id": RUN_ID, "selected": true,
            "text": "Mara.", "continuation": {"kind": "absent"}}),
        serde_json::json!({"kind": "prose_change", "decision_id": RUN_ID, "selected": true,
            "text": "", "producer_input": "[]", "continuation": {"kind": "absent"},
            "authoritative": false,
            "opened_proposal": {"kind": "present", "proposal_id": RUN_ID}}),
        serde_json::json!({"kind": "tool_request", "decision_id": RUN_ID, "calls": []}),
        serde_json::json!({"kind": "execution_refused", "capability": "write"}),
    ];
    let successor = |disposition: &str, pause_reason: Option<&str>| {
        serde_json::from_value(serde_json::json!({
            "kind": "present", "recovery_id": RUN_ID, "disposition": disposition,
            "pause_reason": pause_reason, "predecessor_model_attempt_id": RUN_ID,
            "model_invocation_id": RUN_ID, "predecessor_fenced": true, "allowance_consumed": false,
            "predecessor_usage_kind": "unknown", "predecessor_reservation_released": true,
            "successor_settles_predecessor": false, "supplies_tool_call": false,
            "advances_predecessor_continuation": false, "reuses_changed_context": false,
        }))
        .expect("a present successor decodes")
    };
    let absent = || contracts::OptionalUnknownCreateSuccessorInspect::Absent;
    let cases = [
        (Queued, absent(), false),
        (Claimed, absent(), false),
        (Waiting, absent(), true),
        // A command paused these two Runs: the second one after a successor of an earlier RunStep.
        (Paused, absent(), false),
        (Paused, successor("dispatched", None), false),
        (
            Paused,
            successor("paused", Some("budget_insufficient")),
            true,
        ),
        (Completed, absent(), true),
        (Refused, absent(), true),
        (Cancelled, absent(), true),
    ];
    for (status, unknown_create_successor, settled) in cases {
        for decision in &decisions {
            let mut run = answer(status.clone());
            run.decision = serde_json::from_value(decision.clone()).expect("a decision decodes");
            run.unknown_create_successor = unknown_create_successor.clone();
            assert_eq!(works_no_more(&run), settled, "{status:?} {decision}");
        }
    }
}

/// The watch of a Run that opened a Proposal and then stopped with no result gives one event and
/// ends.
#[tokio::test(start_paused = true)]
async fn the_watch_of_a_run_that_opened_a_proposal_ends_when_the_run_waits() {
    let mut waiting = answer(contracts::AgentRunStatus::Waiting);
    waiting.decision = serde_json::from_value(serde_json::json!({
        "kind": "prose_change", "decision_id": RUN_ID, "selected": true, "text": "",
        "producer_input": "[]", "continuation": {"kind": "absent"}, "authoritative": false,
        "opened_proposal": {"kind": "present", "proposal_id": RUN_ID},
    }))
    .expect("a decision decodes");
    let (events, _) = open(oks(&[&waiting]), Duration::ZERO, None).await;
    assert_eq!(all(&mut opened(events)).await.len(), 1);
}

/// A kept request whose Client Session Binding the Server holds.
fn kept_request() -> KeptRequest {
    let state = Arc::new(ServerState::new(bound_config(ORIGIN, ORIGIN)));
    let mut headers = HeaderMap::new();
    for (name, value) in [
        ("host", HOST),
        ("origin", ORIGIN),
        ("cookie", "storyos_session=opaque-a"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    KeptRequest {
        state,
        headers,
        project_id: PROJECT_ID.to_owned(),
        run_id: RUN_ID.to_owned(),
    }
}

fn problem_of(refusal: ApiError) -> (StatusCode, String) {
    (refusal.0, refusal.1.0.code)
}

/// The admission of the first event and each later read of a watch admit the kept request again.
#[tokio::test]
async fn each_event_of_a_watch_admits_the_kept_request_again() {
    let mut kept = kept_request();
    // The admission passes, and the test Server has no Project store.
    let admitted = (
        kept.admit().err().map(problem_of),
        kept.read().await.err().map(problem_of),
    );
    kept.state
        .live_session_bindings
        .lock()
        .expect("session bindings")
        .clear();
    let refused = (
        kept.admit().err().map(problem_of),
        kept.read().await.err().map(problem_of),
    );
    let no_store = project_reader(&kept.state).await.err().map(problem_of);
    let refusal = Some(problem_of(authentication_required()));
    assert_eq!(
        [admitted, refused],
        [(None, no_store), (refusal.clone(), refusal)]
    );
}
