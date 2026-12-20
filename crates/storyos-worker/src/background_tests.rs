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

#[tokio::test]
async fn only_a_command_wait_reports_that_background_work_can_continue() {
    for (deferred, still_waiting, reports) in [
        (None, false, 0),
        (Some(CompleteAgentRun::DeferredForAuthorRun), false, 0),
        (Some(CompleteAgentRun::DeferredForCommand), false, 1),
        (Some(CompleteAgentRun::DeferredForCommand), true, 1),
    ] {
        let (read, write) = std::io::pipe().unwrap();
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_writer(std::sync::Arc::new(write))
            .finish();
        let guard = tracing::subscriber::set_default(subscriber);
        let destination = fake_destination();
        let store = index_store(0);
        let mut background = Background::default();

        // The first vector queues a Run. Only a wait at the next claim can stop the index.
        assert!(step(&store, &destination, &mut background).await);
        store.work.lock().unwrap().defer_once = deferred;
        assert!(step(&store, &destination, &mut background).await);
        assert!(background.index.is_some());
        if still_waiting {
            store.work.lock().unwrap().command_waiting = true;
            assert!(!step(&store, &destination, &mut background).await);
            assert!(!step(&store, &destination, &mut background).await);
            assert!(background.index.is_none());
            store.work.lock().unwrap().command_waiting = false;
        } else {
            assert!(step(&store, &destination, &mut background).await);
            assert!(step(&store, &destination, &mut background).await);
        }
        assert!(!step(&store, &destination, &mut background).await);
        assert!(!step(&store, &destination, &mut background).await);

        drop(guard);
        let output = std::io::read_to_string(read).unwrap();
        let message = "Worker background work can continue after a command lock wait";
        assert_eq!(output.matches(message).count(), reports, "{output}");
        assert_eq!(
            output.matches("Worker index step deferred").count(),
            usize::from(still_waiting)
        );
        assert!(
            !output.contains("Worker background work deferred"),
            "{output}"
        );
    }
}
