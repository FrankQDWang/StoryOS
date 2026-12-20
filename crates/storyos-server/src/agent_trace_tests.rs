use super::*;
use crate::tests::bound_config;

#[tokio::test]
async fn a_changed_session_cannot_receive_a_pending_one_time_answer() {
    let origin = "http://127.0.0.1:3000";
    let state = ServerState::new(bound_config(origin, origin));
    let request = Request {
        origin: origin.to_owned(),
        session: "opaque-a".to_owned(),
        project_id: "018f0000-0000-7001-8000-000000000002".to_owned(),
        operation: Operation::Summary {
            run_id: "018f0000-0000-7001-8000-000000000003".to_owned(),
        },
    };
    let (headers, project) = source(&request).unwrap();
    let Ok(scope) = admit_agent_run_read(&state, &headers, &project) else {
        panic!("expected an admitted read")
    };
    let pending = json!({"project_id": project});
    let receive = async || {
        let (sender, mut client) = UnixStream::pair().unwrap();
        let _ = send_one(&state, &headers, &scope, &pending, sender).await;
        let mut bytes = Vec::new();
        client.read_to_end(&mut bytes).await.unwrap();
        bytes
    };
    assert_eq!(
        serde_json::from_slice::<Value>(&receive().await).unwrap(),
        pending
    );
    state
        .live_session_bindings
        .lock()
        .unwrap()
        .get_mut("opaque-a")
        .unwrap()
        .owner_user_id = crate::UserId::new("018f0000-0000-7001-8000-000000000004");
    assert!(admit_agent_run_read(&state, &headers, &project).is_ok());
    assert!(receive().await.is_empty());
    state.live_session_bindings.lock().unwrap().clear();
    assert!(receive().await.is_empty());
}
