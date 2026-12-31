use storyos_application::{DeletedManuscript, GetManuscriptTree};

use super::*;

pub(super) async fn get_manuscript_tree(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<contracts::GetManuscriptTreeResponse>, ApiError> {
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    let reader = project_reader(&state).await?;
    let tree = match reader
        .get_manuscript_tree(&scope)
        .await
        .map_err(service_unavailable)?
    {
        GetManuscriptTree::Missing => return Err(resource_unavailable()),
        GetManuscriptTree::SnapshotExpired => {
            return Err(problem(
                StatusCode::CONFLICT,
                "snapshot_expired",
                "The Snapshot is no longer available.",
            ));
        }
        GetManuscriptTree::Found(tree) => *tree,
    };
    let project_scope = contract_scope(&scope);
    Ok(Json(contracts::GetManuscriptTreeResponse {
        schema_id: contracts::GET_MANUSCRIPT_TREE_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: project_scope.clone(),
        tree_revision: tree.tree_revision.to_string(),
        snapshot: contracts::SnapshotDescriptor {
            snapshot_id: tree.snapshot.snapshot_id,
            project_scope,
            snapshot_kind: contracts::SnapshotKind::Canonical,
            project_activity_position: tree.snapshot.project_activity_position.to_string(),
            source_watermarks: contracts::CanonicalSnapshotMaps {},
            projection_generations: contracts::CanonicalSnapshotMaps {},
            redaction_profile: tree.snapshot.redaction_profile,
            schema_profile: tree.snapshot.schema_profile,
            replay_generation: tree.snapshot.replay_generation.to_string(),
            created_at: tree.snapshot.created_at,
            expires_at: tree.snapshot.expires_at,
        },
        volumes: tree
            .volumes
            .into_iter()
            .map(|volume| contracts::ManuscriptVolumeNode {
                volume_id: volume.volume_id.as_ref().to_owned(),
                title: volume.title,
                order: volume.order.to_string(),
                chapters: volume
                    .chapters
                    .into_iter()
                    .map(|chapter| contracts::ManuscriptChapterNode {
                        chapter_id: chapter.chapter_id.as_ref().to_owned(),
                        title: chapter.title,
                        order: chapter.order.to_string(),
                    })
                    .collect(),
            })
            .collect(),
        author_undo_frontier_sequence: tree
            .author_undo_frontier_sequence
            .map(|sequence| sequence.to_string()),
        deleted: contract_deleted(tree.deleted),
    }))
}

/// The deleted Chapters and Volumes. A Project with none has no such part.
fn contract_deleted(deleted: DeletedManuscript) -> Option<contracts::DeletedManuscriptNodes> {
    if deleted == DeletedManuscript::default() {
        return None;
    }
    Some(contracts::DeletedManuscriptNodes {
        chapters: (deleted.chapters.into_iter())
            .map(|chapter| contracts::DeletedChapterNode {
                chapter_id: chapter.chapter_id.as_ref().to_owned(),
                volume_id: chapter.volume_id.as_ref().to_owned(),
                title: chapter.title,
                character_count: chapter.character_count.to_string(),
                deleted_at: chapter.deleted_at,
                next_chapter_id: chapter.next_chapter_id.map(|next| next.as_ref().to_owned()),
            })
            .collect(),
        volumes: (deleted.volumes.into_iter())
            .map(|volume| contracts::DeletedVolumeNode {
                volume_id: volume.volume_id.as_ref().to_owned(),
                title: volume.title,
                next_volume_id: volume.next_volume_id.map(|next| next.as_ref().to_owned()),
            })
            .collect(),
    })
}
