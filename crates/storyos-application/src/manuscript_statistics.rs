use std::collections::HashSet;

use storyos_core::{STATISTICS_COUNTING_PROFILE, count_stored_texts};

use crate::{
    CanonicalSnapshot, ChapterId, ProjectReadError, ProjectScope,
    manuscript_search::{
        ManuscriptSearchFactExtent, ManuscriptSearchFacts, ManuscriptSearchRead,
        ManuscriptSearchReader,
    },
};

pub const MANUSCRIPT_STATISTICS_PROJECTION_KIND: &str = "manuscript_statistics";
pub const MANUSCRIPT_STATISTICS_LIMIT_PROFILE_REVISION: &str = "storyos.foundation.absolute.v1";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptStatisticsRequest {
    pub required_watermark: Option<u64>,
    /// The start of the day of the author, in milliseconds from 1970-01-01T00:00:00Z.
    pub start_of_day: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterStatistics {
    pub chapter_id: ChapterId,
    pub word_count: u64,
    pub character_count: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptTotals {
    pub chapter_count: u64,
    pub word_count: u64,
    pub character_count: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptStatisticsPage {
    pub source_snapshot: CanonicalSnapshot,
    pub projection_kind: String,
    pub projection_generation: u64,
    pub projection_watermark: u64,
    pub required_watermark: Option<u64>,
    pub counting_profile: String,
    pub lag: u64,
    pub current_chapter: Option<ChapterStatistics>,
    pub manuscript: ManuscriptTotals,
    /// The characters of the manuscript at the start of the day, for a request that names one.
    pub character_count_at_start_of_day: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GetManuscriptStatistics {
    Missing,
    SnapshotExpired,
    ProjectionNotReady {
        source_snapshot: CanonicalSnapshot,
        projection_watermark: u64,
        required_watermark: u64,
    },
    Ready(ManuscriptStatisticsPage),
}

pub async fn get_manuscript_statistics(
    reader: &impl ManuscriptSearchReader,
    scope: &ProjectScope,
    request: &ManuscriptStatisticsRequest,
) -> Result<GetManuscriptStatistics, ProjectReadError> {
    match reader
        .read_search_facts(
            scope,
            ManuscriptSearchFactExtent::AllChapterTexts {
                since: request.start_of_day,
            },
        )
        .await?
    {
        ManuscriptSearchRead::Missing => Ok(GetManuscriptStatistics::Missing),
        ManuscriptSearchRead::SnapshotExpired => Ok(GetManuscriptStatistics::SnapshotExpired),
        ManuscriptSearchRead::Ready(facts) => Ok(evaluate_statistics(*facts, request)),
    }
}

fn evaluate_statistics(
    facts: ManuscriptSearchFacts,
    request: &ManuscriptStatisticsRequest,
) -> GetManuscriptStatistics {
    let projection_watermark = facts.snapshot.project_activity_position;
    if let Some(required) = request.required_watermark
        && required > projection_watermark
    {
        return GetManuscriptStatistics::ProjectionNotReady {
            source_snapshot: facts.snapshot,
            projection_watermark,
            required_watermark: required,
        };
    }
    let mut manuscript = ManuscriptTotals {
        chapter_count: 0,
        word_count: 0,
        character_count: 0,
    };
    // A Chapter with no change has the count of now, and each other one has the count of its earlier text.
    let changed: HashSet<&str> = (facts.changed_chapters.iter())
        .map(|chapter| chapter.chapter_id.as_ref())
        .collect();
    let mut at_start_of_day = (facts.changed_chapters.iter())
        .map(|chapter| {
            count_stored_texts(chapter.texts_before.iter().map(String::as_str)).character_count
        })
        .fold(0_u64, u64::saturating_add);
    let mut current_chapter = None;
    for chapter in &facts.chapters {
        let counted = count_stored_texts(chapter.blocks.iter().map(|block| block.text.as_str()));
        manuscript.chapter_count = manuscript.chapter_count.saturating_add(1);
        manuscript.word_count = manuscript.word_count.saturating_add(counted.word_count);
        manuscript.character_count = manuscript
            .character_count
            .saturating_add(counted.character_count);
        if !changed.contains(chapter.chapter_id.as_ref()) {
            at_start_of_day = at_start_of_day.saturating_add(counted.character_count);
        }
        if facts.current_chapter_id.as_ref() == Some(&chapter.chapter_id) {
            current_chapter = Some(ChapterStatistics {
                chapter_id: chapter.chapter_id.clone(),
                word_count: counted.word_count,
                character_count: counted.character_count,
            });
        }
    }
    GetManuscriptStatistics::Ready(ManuscriptStatisticsPage {
        source_snapshot: facts.snapshot,
        projection_kind: MANUSCRIPT_STATISTICS_PROJECTION_KIND.to_owned(),
        projection_generation: projection_watermark,
        projection_watermark,
        required_watermark: request.required_watermark,
        counting_profile: STATISTICS_COUNTING_PROFILE.to_owned(),
        lag: 0,
        current_chapter,
        manuscript,
        character_count_at_start_of_day: request.start_of_day.map(|_| at_start_of_day),
    })
}

#[cfg(test)]
#[path = "manuscript_statistics_tests.rs"]
mod tests;
