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
