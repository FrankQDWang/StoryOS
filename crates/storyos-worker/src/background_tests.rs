use super::*;

#[tokio::test(start_paused = true)]
async fn a_command_lock_wait_stops_the_index_after_its_first_vector_and_keeps_the_due_row() {
    let store = index_store(0);
    let destination = fake_destination();
    let mut background = Background::default();
    assert!(step(&store, &destination, &mut background).await);
    {
        let mut work = store.work.lock().unwrap();
        work.command_waiting = true;
        work.schedule_rows = 1;
    }
    // The first embedding request queued an author Run.
    assert!(step(&store, &destination, &mut background).await);
    assert!(!step(&store, &destination, &mut background).await);
    assert!(!step(&store, &destination, &mut background).await);
    assert_eq!(store.work.lock().unwrap().schedule_rows, 1);
    store.work.lock().unwrap().command_waiting = false;
    assert!(step(&store, &destination, &mut background).await);
    assert!(!step(&store, &destination, &mut background).await);
    // The previous lease expires. The next claim uses the first vector again.
    store.work.lock().unwrap().index_claimed = false;
    assert!(step(&store, &destination, &mut background).await);
    assert!(step(&store, &destination, &mut background).await);
    assert_eq!(
        store.work.lock().unwrap().events,
        [
            "index_claim",
            "request",
            "agent_run",
            "schedule",
            "index_claim",
            "request",
            "completed"
        ]
    );
}

#[tokio::test]
async fn a_one_shot_worker_sends_no_second_index_request_when_a_command_starts_to_wait() {
    let store = index_store(0);
    store.work.lock().unwrap().wait_after_vector = true;
    run_once(&store, &fake_destination()).await.unwrap();
    let work = store.work.lock().unwrap();
    assert_eq!(work.events, ["index_claim", "request"]);
    assert!(work.index_claimed);
}

#[derive(Clone, Default)]
struct Projection(std::sync::Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Projection {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn only_a_command_wait_reports_that_background_work_can_continue() {
    for (result, still_waiting, reports) in [
        (None, false, 0),
        (Some(Err(CompleteAgentRunError::StaleFence)), false, 0),
        (Some(Ok(CompleteAgentRun::DeferredForAuthorRun)), false, 0),
        (Some(Ok(CompleteAgentRun::DeferredForCommand)), false, 1),
        (Some(Ok(CompleteAgentRun::DeferredForCommand)), true, 1),
    ] {
        let case = format!("{result:?}, still_waiting = {still_waiting}");
        let projection = Projection::default();
        let writer = projection.clone();
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_writer(move || writer.clone())
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);
        let output = || String::from_utf8(projection.0.lock().unwrap().clone()).unwrap();
        let permitted = || {
            output()
                .matches("Worker background work can continue after a command lock wait")
                .count()
        };
        let destination = fake_destination();
        let store = index_store(0);
        let mut background = Background::default();

        // The first vector queues a Run. Only a wait at the next claim can stop the index.
        assert!(step(&store, &destination, &mut background).await, "{case}");
        store.work.lock().unwrap().next_run_result = result;
        assert!(step(&store, &destination, &mut background).await, "{case}");
        assert_eq!(permitted(), 0, "{case}");
        if still_waiting {
            store.work.lock().unwrap().command_waiting = true;
            assert!(!step(&store, &destination, &mut background).await, "{case}");
            assert!(!step(&store, &destination, &mut background).await, "{case}");
            assert_eq!(permitted(), 0, "{case}");
            store.work.lock().unwrap().command_waiting = false;
        }
        assert_eq!(
            step(&store, &destination, &mut background).await,
            !still_waiting,
            "{case}"
        );
        assert_eq!(permitted(), reports, "{case}");
        if !still_waiting {
            assert!(step(&store, &destination, &mut background).await, "{case}");
        }
        assert!(!step(&store, &destination, &mut background).await, "{case}");
        assert_eq!(permitted(), reports, "{case}");
        let mut expected = vec!["index_claim", "request", "agent_run"];
        if !still_waiting {
            expected.extend(["request", "completed"]);
        }
        assert_eq!(store.work.lock().unwrap().events, expected, "{case}");
        assert_eq!(
            output().matches("Worker index step deferred").count(),
            usize::from(still_waiting),
            "{case}"
        );
        assert!(
            !output().contains("Worker background work deferred"),
            "{case}"
        );
    }
}
