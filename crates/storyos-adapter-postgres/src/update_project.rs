use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, UpdateProjectInput, UpdateProjectSettlement,
};
use storyos_core::{
    ProjectListing, TransitionOutcome, UpdateProject as CoreUpdateProject, UpdateProjectApplied,
    UpdateProjectRefusal, update_project as classify_update_project,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectCommand, ReplayEffect,
    one_row, settle_project_command, unavailable,
};

impl PostgresProjectReader {
    /// Settles one Update Project (rename) as a Project setting command.
    pub async fn update_project(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &UpdateProjectInput,
    ) -> Result<UpdateProjectSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for UpdateProjectInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::UpdateProject,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "project_updated",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = ActivityOnly;
    type Applied = UpdateProjectApplied;
    type Plan = ();
    type Settlement = UpdateProjectSettlement;
    type Reads = tokio_postgres::Row;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, Self::Error> {
        client
            .query_one(
                "SELECT title, revision::text, archived, paragraph_first_line FROM storyos.projects
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                &[
                    &envelope.project_scope.owner_user_id.as_ref(),
                    &envelope.project_scope.project_id.as_ref(),
                ],
            )
            .await
            .map_err(unavailable)
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        row: tokio_postgres::Row,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let classified = classify_update_project(&CoreUpdateProject {
            expected_revision: self.expected_revision,
            current_revision: row
                .get::<_, String>(/*idx*/ 1)
                .parse()
                .map_err(unavailable)?,
            title: self.title.clone(),
            current_title: row.get(/*idx*/ 0),
            listing: self.listing,
            current_listing: if row.get(/*idx*/ 2) {
                ProjectListing::Archived
            } else {
                ProjectListing::Listed
            },
            paragraph_first_line: self.paragraph_first_line,
            current_paragraph_first_line: crate::manuscript_block::first_line_from_text(
                row.get(/*idx*/ 3),
            )
            .ok_or_else(|| unavailable("unknown paragraph_first_line of a Project"))?,
        });
        let outcome = match classified {
            TransitionOutcome::Applied(applied) => TransitionOutcome::Applied((applied, ())),
            TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(UpdateProjectRefusal::InvalidTitle) => {
                return Err(ProjectCommandError::BindingConflict);
            }
        };
        Ok(Classification::project_command(outcome))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        _plan: (),
        applied: UpdateProjectApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let (title, revision) = (applied.title.clone(), applied.revision.to_string());
        let write = ActivityWrite {
            activity: serde_json::json!({ "title": title, "revision": revision }),
            effect: applied,
        };
        Ok(CommandWrite::with_rows(
            write,
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let updated = client
                        .execute(
                            "UPDATE storyos.projects
                                SET title = $3, revision = $4::text::bigint,
                                    archived = coalesce($6, archived),
                                    paragraph_first_line = coalesce($7, paragraph_first_line)
                              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                                AND revision = $5::text::bigint",
                            &[
                                &envelope.project_scope.owner_user_id.as_ref(),
                                &envelope.project_scope.project_id.as_ref(),
                                &title,
                                &revision,
                                &input.expected_revision.to_string(),
                                &input
                                    .listing
                                    .map(|listing| listing == ProjectListing::Archived),
                                &input
                                    .paragraph_first_line
                                    .map(crate::manuscript_block::first_line_text),
                            ],
                        )
                        .await;
                    one_row(updated, "Project revision changed under FOR UPDATE")
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<UpdateProjectApplied, ReplayFault> {
        Ok(UpdateProjectApplied {
            title: replay.activity_text("title")?,
            revision: replay.activity_u64("revision")?,
        })
    }
}
