//! The Volume rank batch of Update Volume: sparse order, removed Volume rows, and storage-key
//! exhaustion. `command_sequence_tests/` owns replay and the rollback of a failed rank write.

use storyos_application::{
    GetManuscriptTree, ProjectCommandError, ProjectScope, UpdateVolumeInput, VolumeId, VolumeNode,
    get_manuscript_tree,
};
use storyos_core::{TransitionOutcome, UpdateVolumeApplied};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    UPDATE_VOLUME, named_call, titled_volume, update_volume,
};
use crate::shared_tests::command_sequence_support::{
    applied, durable_project_rows, seed_project, stores,
};
use crate::shared_tests::delete_structure::settle_delete_volume;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::test_leads::block_suffix;

async fn removed_volume_state(
    admin: &crate::statement_cache::Client,
    scope: &ProjectScope,
) -> serde_json::Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_object('volume', to_jsonb(volume),
                                                'removal', to_jsonb(removal))
                              ORDER BY volume.manuscript_object_id)::text
               FROM storyos.manuscript_objects AS volume
               JOIN storyos.volume_removal_decisions AS removal
                 ON removal.owner_user_id = volume.owner_user_id
                AND removal.project_id = volume.project_id
                AND removal.volume_id = volume.manuscript_object_id
              WHERE volume.owner_user_id = $1::text::uuid AND volume.project_id = $2::text::uuid",
        &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
    )
    .await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn volume_rank_batch_keeps_sparse_order_and_removed_volume_rows() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (mut store, admin) = stores().await;
    store.challenge_rate_clock_unix_seconds = Some(60);
    let scope = seed_project(&store, "6870").await;
    let mut volumes = Vec::new();
    for index in 0..4 {
        let suffix = format!(
            "{:04x}",
            block_suffix(0x6871, u16::try_from(index).unwrap())
        );
        let title = format!("Volume {}", index + 1);
        volumes.push(titled_volume(&store, &scope, &suffix, &title, index + 1).await);
    }
    settle_delete_volume(
        &store,
        &scope,
        "6875",
        &volumes[1],
        /*expected_tree_revision*/ 5,
    )
    .await;
    admin
        .batch_execute(
            "CREATE TABLE public.storyos_issue_687_counts (
           object_calls bigint NOT NULL DEFAULT 0, project_calls bigint NOT NULL DEFAULT 0,
           rank_calls bigint NOT NULL DEFAULT 0, rank_rows bigint NOT NULL DEFAULT 0);
         INSERT INTO public.storyos_issue_687_counts DEFAULT VALUES;
         CREATE FUNCTION public.storyos_issue_687_count_objects()
         RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
         SET search_path = pg_catalog, public AS $$
         DECLARE changed bigint;
         BEGIN
           SELECT count(*) INTO changed FROM new_rows n JOIN old_rows o
             USING (owner_user_id, project_id, manuscript_object_id)
            WHERE n.object_kind = 'volume' AND n.tree_order IS DISTINCT FROM o.tree_order
              AND n.tree_order < o.tree_order;
           UPDATE public.storyos_issue_687_counts
              SET object_calls = object_calls + 1,
                  rank_calls = rank_calls + CASE WHEN changed > 0 THEN 1 ELSE 0 END,
                  rank_rows = rank_rows + changed;
           RETURN NULL;
         END $$;
         CREATE FUNCTION public.storyos_issue_687_count_projects()
         RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
         SET search_path = pg_catalog, public AS $$
         BEGIN
           UPDATE public.storyos_issue_687_counts SET project_calls = project_calls + 1;
           RETURN NULL;
         END $$;
         CREATE TRIGGER storyos_issue_687_objects AFTER UPDATE ON storyos.manuscript_objects
         REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
         EXECUTE FUNCTION public.storyos_issue_687_count_objects();
         CREATE TRIGGER storyos_issue_687_projects AFTER UPDATE ON storyos.projects
         FOR EACH STATEMENT EXECUTE FUNCTION public.storyos_issue_687_count_projects();",
        )
        .await
        .unwrap();

    let input = UpdateVolumeInput {
        volume_id: VolumeId::new(volumes[3].clone()),
        title: "Rejected title".to_owned(),
        order: 1,
        expected_tree_revision: 6,
    };
    let command = named_call(&store, &scope, "6879", &UPDATE_VOLUME, input).await;
    admin
        .execute(
            "UPDATE storyos.manuscript_objects SET tree_order = 9223372036854775807
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &volumes[1],
            ],
        )
        .await
        .unwrap();
    let before_overflow = durable_project_rows(&admin, &scope).await;
    let Err(ProjectCommandError::Unavailable(error)) = update_volume(&store, &command).await else {
        panic!("storage-key exhaustion must fail atomically");
    };
    assert!(format!("{error:?}").contains("E22003"));
    assert_eq!(durable_project_rows(&admin, &scope).await, before_overflow);
    admin
        .execute(
            "UPDATE storyos.manuscript_objects SET tree_order = 2
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $3::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &volumes[1],
            ],
        )
        .await
        .unwrap();

    for (index, order, title, expected_ids, expected_titles, expected_calls) in [
        (
            0,
            1,
            "Volume 4",
            [3, 0, 2],
            ["Volume 4", "Volume 1", "Volume 3"],
            (4, 1, 3),
        ),
        (
            1,
            3,
            "Volume 4",
            [0, 2, 3],
            ["Volume 1", "Volume 3", "Volume 4"],
            (4, 1, 3),
        ),
        (
            2,
            3,
            "Renamed 4",
            [0, 2, 3],
            ["Volume 1", "Volume 3", "Renamed 4"],
            (2, 0, 0),
        ),
        (
            3,
            1,
            "Renamed 4",
            [3, 0, 2],
            ["Renamed 4", "Volume 1", "Volume 3"],
            (4, 1, 3),
        ),
        (
            4,
            3,
            "Renamed 4",
            [0, 2, 3],
            ["Volume 1", "Volume 3", "Renamed 4"],
            (4, 1, 3),
        ),
    ] {
        store.challenge_rate_clock_unix_seconds = Some(120 + index as i64 * 60);
        if index == 3 {
            admin
                .execute(
                    "UPDATE storyos.manuscript_objects SET tree_order = 1000002
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND manuscript_object_id = $3::text::uuid",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &volumes[1],
                    ],
                )
                .await
                .unwrap();
        }
        admin
            .execute(
                "UPDATE public.storyos_issue_687_counts
            SET object_calls = 0, project_calls = 0, rank_calls = 0, rank_rows = 0",
                &[],
            )
            .await
            .unwrap();
        let removed_before = removed_volume_state(&admin, &scope).await;
        let revision = 6 + index;
        let suffix = format!(
            "{:04x}",
            block_suffix(0x7051, u16::try_from(index).unwrap())
        );
        let input = UpdateVolumeInput {
            volume_id: VolumeId::new(volumes[3].clone()),
            title: title.to_owned(),
            order,
            expected_tree_revision: revision,
        };
        let command = named_call(&store, &scope, &suffix, &UPDATE_VOLUME, input).await;
        let settlement = update_volume(&store, &command).await.unwrap();
        let (effect, authority) = applied(&settlement);
        assert_eq!(
            effect,
            UpdateVolumeApplied {
                title: title.to_owned(),
                order,
                tree_revision: revision + 1,
            }
        );
        let counts = admin
            .query_one(
                "SELECT object_calls + project_calls, rank_calls, rank_rows
               FROM public.storyos_issue_687_counts",
                &[],
            )
            .await
            .unwrap();
        assert_eq!(
            (
                counts.get::<_, i64>(0),
                counts.get::<_, i64>(1),
                counts.get::<_, i64>(2)
            ),
            expected_calls
        );
        let GetManuscriptTree::Found(tree) = get_manuscript_tree(&store, &scope).await.unwrap()
        else {
            panic!("the Project still has a canonical tree")
        };
        assert_eq!(
            tree.volumes,
            expected_ids
                .into_iter()
                .zip(expected_titles)
                .enumerate()
                .map(|(index, (id, title))| VolumeNode {
                    volume_id: VolumeId::new(volumes[id].clone()),
                    title: title.to_owned(),
                    order: index as u64 + 1,
                    chapters: Vec::new(),
                })
                .collect::<Vec<_>>()
        );
        assert_eq!(
            (
                tree.tree_revision,
                tree.snapshot.snapshot_id,
                tree.snapshot.project_activity_position
            ),
            (
                revision + 1,
                authority.snapshot_id.clone(),
                match &settlement.outcome {
                    TransitionOutcome::Applied(applied) => applied.project_activity_position,
                    other => panic!("the reorder must apply, got {other:?}"),
                }
            )
        );
        assert_eq!(removed_volume_state(&admin, &scope).await, removed_before);
    }

    admin
        .batch_execute(
            "DROP TRIGGER storyos_issue_687_objects ON storyos.manuscript_objects;
         DROP TRIGGER storyos_issue_687_projects ON storyos.projects;
         DROP FUNCTION public.storyos_issue_687_count_objects();
         DROP FUNCTION public.storyos_issue_687_count_projects();
         DROP TABLE public.storyos_issue_687_counts;",
        )
        .await
        .unwrap();
}
