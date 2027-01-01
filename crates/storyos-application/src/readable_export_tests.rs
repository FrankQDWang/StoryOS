use storyos_core::{
    READABLE_EXPORT_PROFILE, READABLE_EXPORT_UNAVAILABLE_MARKER, render_readable_manuscript,
};

use super::*;
use crate::{
    CanonicalSnapshot, ChapterId, ChapterNode, DeletedManuscript, VolumeId, VolumeNode,
    manuscript_search::{ManuscriptSearchBlockFact, ManuscriptSearchChapterFact},
};

fn snapshot() -> CanonicalSnapshot {
    CanonicalSnapshot {
        snapshot_id: "snapshot".to_owned(),
        project_activity_position: 2,
        replay_generation: 1,
        floor_position: 0,
        redaction_profile: "storyos.author.v1".to_owned(),
        schema_profile: "storyos.public.release.1".to_owned(),
        created_at: "2026-08-31T00:00:00.000Z".to_owned(),
        expires_at: None,
    }
}

fn tree(chapters: Vec<(&str, &str)>) -> CanonicalManuscriptTree {
    CanonicalManuscriptTree {
        snapshot: snapshot(),
        tree_revision: 2,
        author_undo_frontier_sequence: None,
        deleted: DeletedManuscript::default(),
        volumes: vec![VolumeNode {
            volume_id: VolumeId::new("volume-a"),
            title: "Volume A".to_owned(),
            order: 1,
            chapters: chapters
                .into_iter()
                .enumerate()
                .map(|(index, (id, title))| ChapterNode {
                    chapter_id: ChapterId::new(id),
                    title: title.to_owned(),
                    order: index as u64 + 1,
                })
                .collect(),
        }],
    }
}

fn search_chapter(id: &str, text: &str) -> ManuscriptSearchChapterFact {
    ManuscriptSearchChapterFact {
        chapter_id: ChapterId::new(id),
        volume_order: 1,
        chapter_order: 1,
        volume_title: "Volume".to_owned(),
        title: "Chapter".to_owned(),
        head_revision_id: "revision".to_owned(),
        blocks: vec![ManuscriptSearchBlockFact {
            manuscript_block_id: format!("{id}-block"),
            block_kind: storyos_core::ManuscriptBlockKind::Paragraph,
            text: text.to_owned(),
            first_line: None,
        }],
    }
}

#[test]
fn live_tree_order_joins_block_text_and_marks_unavailable_chapters() {
    let volumes = readable_volumes_from_canonical_facts(
        &tree(vec![("chapter-a", "Chapter A"), ("chapter-b", "Chapter B")]),
        &[search_chapter("chapter-a", "Hello world")],
        storyos_core::FirstLine::Indented,
    );
    assert_eq!(
        render_readable_manuscript(READABLE_EXPORT_PROFILE, &volumes),
        format!(
            "Volume A\n\nChapter A\n\n\u{3000}\u{3000}Hello world\n\nChapter B\n\n{READABLE_EXPORT_UNAVAILABLE_MARKER}\n"
        )
    );
}

fn two_volume_tree() -> CanonicalManuscriptTree {
    let volume = |id: &str, chapters: &[&str]| VolumeNode {
        volume_id: VolumeId::new(id),
        title: id.to_owned(),
        order: 1,
        chapters: chapters
            .iter()
            .enumerate()
            .map(|(index, id)| ChapterNode {
                chapter_id: ChapterId::new(*id),
                title: (*id).to_owned(),
                order: index as u64 + 1,
            })
            .collect(),
    };
    CanonicalManuscriptTree {
        volumes: vec![
            volume("v1", &["c1", "c2"]),
            volume("empty", &[]),
            volume("v2", &["c3", "c4"]),
        ],
        ..tree(Vec::new())
    }
}

fn chapter_titles(tree: &CanonicalManuscriptTree) -> Vec<(String, Vec<String>)> {
    tree.volumes
        .iter()
        .map(|volume| {
            (
                volume.title.clone(),
                volume
                    .chapters
                    .iter()
                    .map(|chapter| chapter.title.clone())
                    .collect(),
            )
        })
        .collect()
}

#[test]
fn a_selection_keeps_its_chapters_with_their_numbers_in_the_book_and_only_their_volumes() {
    let selected = |ids: &[&str]| {
        ReadableExportExtent::SelectedChapters(ids.iter().map(|id| (*id).to_owned()).collect())
    };
    let volume = |title: &str, chapters: &[&str]| {
        let chapters = chapters.iter().map(|title| (*title).to_owned());
        (title.to_owned(), chapters.collect::<Vec<_>>())
    };
    let first = volume("v1", &["第1章 c1", "第2章 c2"]);
    let second = volume("v2", &["第3章 c3", "第4章 c4"]);
    let each = vec![first.clone(), volume("empty", &[]), second.clone()];
    for (extent, expected) in [
        (ReadableExportExtent::EachChapter, each),
        (selected(&["c4", "c1", "c3", "c2"]), vec![first, second]),
        (
            selected(&["c4", "c2"]),
            vec![volume("v1", &["第2章 c2"]), volume("v2", &["第4章 c4"])],
        ),
        (selected(&["c3"]), vec![volume("v2", &["第3章 c3"])]),
    ] {
        let kept = tree_of_readable_export_extent(two_volume_tree(), &extent)
            .expect("a selection of live Chapters is admitted");
        assert_eq!(chapter_titles(&kept), expected, "{extent:?}");
    }
}

#[test]
fn a_selection_that_is_not_a_set_of_live_chapters_is_refused() {
    for ids in [
        vec![],
        vec!["c1", "c1"],
        vec!["c1", "deleted"],
        vec!["chapter-of-another-project"],
    ] {
        let extent =
            ReadableExportExtent::SelectedChapters(ids.iter().map(|id| (*id).to_owned()).collect());
        assert_eq!(
            tree_of_readable_export_extent(two_volume_tree(), &extent),
            Err(ReadableExportSelectionChanged),
            "{ids:?}"
        );
    }
}
