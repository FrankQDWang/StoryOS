use storyos_application::AuthorUndoFrontierPlace;

use super::{EditorSessionAcknowledgement, decode_editor_session_acknowledgement};

fn acknowledgement(writer: Option<serde_json::Value>) -> String {
    let mut value = serde_json::json!({
        "snapshot_id": "018f0000-0000-7001-8000-000000000022",
        "chapter_id": "018f0000-0000-7001-8000-000000000003",
        "authoritative_revision_id": "018f0000-0000-7001-8000-000000000004",
        "project_activity_position": "7",
        "created_at": "2026-08-13T08:00:00.000Z",
        "author_undo_frontier_sequence": null,
    });
    if let Some(writer) = writer {
        value["writer"] = writer;
    }
    value.to_string()
}

#[test]
fn an_acknowledgement_from_before_adr_0107_decodes_and_its_writer_object_is_ignored() {
    let expected = EditorSessionAcknowledgement {
        snapshot_id: "018f0000-0000-7001-8000-000000000022".to_owned(),
        chapter_id: "018f0000-0000-7001-8000-000000000003".to_owned(),
        authoritative_revision_id: "018f0000-0000-7001-8000-000000000004".to_owned(),
        project_activity_position: 7,
        created_at: "2026-08-13T08:00:00.000Z".to_owned(),
        author_undo_frontier: None,
    };
    let earlier = serde_json::json!({"kind": "current_writer", "writer_generation": "1"});
    assert_eq!(
        decode_editor_session_acknowledgement(&acknowledgement(None)),
        Ok(expected)
    );
    assert_eq!(
        decode_editor_session_acknowledgement(&acknowledgement(Some(earlier)))
            .map(|ack| ack.project_activity_position),
        Ok(7)
    );
    assert_eq!(
        decode_editor_session_acknowledgement(&acknowledgement(Some(serde_json::json!("1")))),
        Err(())
    );
}

#[test]
fn an_acknowledgement_gives_the_chapter_of_the_author_undo_frontier() {
    let mut value: serde_json::Value = serde_json::from_str(&acknowledgement(None)).unwrap();
    let chapter = "018f0000-0000-7001-8000-000000000003";
    value["author_undo_frontier_chapter_id"] = serde_json::json!(chapter);
    // A Chapter with no sequence is damaged evidence.
    assert_eq!(
        decode_editor_session_acknowledgement(&value.to_string()),
        Err(())
    );
    value["author_undo_frontier_sequence"] = serde_json::json!("9");
    assert_eq!(
        decode_editor_session_acknowledgement(&value.to_string())
            .map(|ack| ack.author_undo_frontier),
        Ok(Some(AuthorUndoFrontierPlace {
            sequence: 9,
            chapter_id: Some(chapter.to_owned()),
        }))
    );
}
