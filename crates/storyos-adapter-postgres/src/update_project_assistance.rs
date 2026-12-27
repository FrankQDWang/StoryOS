use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ProjectAssistanceRecord, ProjectCommandEnvelope, ProjectCommandError, ProjectReadError,
    ProjectScope, UpdateProjectAssistanceInput, UpdateProjectAssistanceSettlement,
};
use storyos_core::{
    AssistanceAvailability, AssistanceBindingPresence, DestinationKind, RuntimeQualification,
    UpdateProjectAssistance as CoreUpdateProjectAssistance, UpdateProjectAssistanceApplied,
    update_project_assistance,
};
use uuid::Uuid;

use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, LockedProject, ProjectCommand, ReplayEffect,
    settle_project_command, unavailable,
};
use crate::project_destination_binding::insert_destination_binding;
use crate::{PostgresProjectReader, read_error};

impl PostgresProjectReader {
    /// Settles one Project assistance setting and keeps the assistance record for exact retry.
    pub async fn update_project_assistance(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &UpdateProjectAssistanceInput,
    ) -> Result<UpdateProjectAssistanceSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for UpdateProjectAssistanceInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::UpdateProjectAssistance,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "project_assistance_updated",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::ProjectAssistance,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = ActivityOnly;
    type Applied = UpdateProjectAssistanceApplied;
    type Plan = ();
    type Settlement = UpdateProjectAssistanceSettlement;
    type Reads = Option<ProjectAssistanceRecord>;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, Self::Error> {
        read_assistance_record(client, &envelope.project_scope)
            .await
            .map_err(unavailable)
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        current: Self::Reads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        if current.is_none() && self.destination.is_none() {
            // A deployment without a model destination has no assistance resource to set.
            return Err(ProjectCommandError::MissingProject);
        }
        let classified = update_project_assistance(&CoreUpdateProjectAssistance {
            binding: match &current {
                None => AssistanceBindingPresence::Uninitialized,
                Some(record) => AssistanceBindingPresence::Initialized {
                    availability: record.availability,
                    revision: record.revision,
                },
            },
            expected_revision: self.expected_revision,
            requested: self.availability,
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, ())),
        ))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ActivitySequences,
        _plan: (),
        applied: UpdateProjectAssistanceApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        // A first binding has a new compatibility Decision.
        let (availability, revision, binding) = match applied {
            UpdateProjectAssistanceApplied::Initialized {
                availability,
                revision,
            } => {
                let destination =
                    (self.destination.clone()).ok_or(ProjectCommandError::MissingProject)?;
                (
                    availability,
                    revision,
                    Some((destination, Uuid::now_v7().to_string())),
                )
            }
            UpdateProjectAssistanceApplied::Changed {
                availability,
                revision,
            } => (availability, revision, None),
        };
        let write = ActivityWrite {
            effect: applied,
            activity: serde_json::json!({
                "availability": availability_text(availability),
                "revision": revision.to_string(),
            }),
        };
        Ok(CommandWrite::with_rows(
            write,
            move |_: &Self, client, envelope| {
                Box::pin(async move {
                    let decision = binding.as_ref().map(|(_, decision)| decision.as_str());
                    let (bound, set) = tokio::join!(
                        biased;
                        async {
                            match &binding {
                                Some((destination, decision)) => {
                                    insert_destination_binding(client, envelope, destination, decision)
                                        .await
                                }
                                None => Ok(()),
                            }
                        },
                        insert_policy_revision(client, envelope, availability, revision, decision),
                    );
                    bound.map_err(unavailable)?;
                    set
                })
            },
        ))
    }

    fn decode(
        &self,
        replay: &CommandReplay,
    ) -> Result<UpdateProjectAssistanceApplied, ReplayFault> {
        let availability = parse_availability(&replay.activity_text("availability")?)
            .map_err(|error| ReplayFault::Unavailable(Box::new(error)))?;
        let revision = replay.activity_u64("revision")?;
        Ok(if self.expected_revision == 0 && revision == 1 {
            UpdateProjectAssistanceApplied::Initialized {
                availability,
                revision,
            }
        } else {
            UpdateProjectAssistanceApplied::Changed {
                availability,
                revision,
            }
        })
    }
}

pub(crate) async fn read_assistance_record(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
) -> Result<Option<ProjectAssistanceRecord>, ProjectReadError> {
    let row = read_assistance_row(client, scope).await?;
    row.as_ref().map(assistance_record).transpose()
}

/// The row of the current assistance of the Project. `assistance_record` reads the columns 0 to 9:
/// availability, policy revision, registration, processing destination, its evidence revision,
/// binding revision, grant, Decision, destination kind, and runtime qualification.
/// `project_destination_binding::binding_offers` reads 2, 8, 9, and the last four: credential
/// reference 10, budget bounds 11, qualification authorization 12, and grant scope 13.
pub(crate) async fn read_assistance_row(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
) -> Result<Option<tokio_postgres::Row>, ProjectReadError> {
    client
        .query_opt(
            "SELECT policy.availability,
                    policy.policy_revision::text,
                    binding.model_registration_revision::text,
                    evidence.processing_destination_identity::text,
                    evidence.evidence_revision::text,
                    binding.project_model_use_binding_revision::text,
                    binding.grant_id::text,
                    decision.external_compatibility_decision::text,
                    identity.destination_kind,
                    decision.runtime_qualification,
                    binding.credential_reference,
                    binding.budget_bounds,
                    decision.qualification_authorization,
                    (SELECT destination_grant.grant_scope
                       FROM storyos.project_destination_grants AS destination_grant
                      WHERE destination_grant.owner_user_id = binding.owner_user_id
                        AND destination_grant.project_id = binding.project_id
                        AND destination_grant.grant_id = binding.grant_id
                        AND destination_grant.processing_destination_identity =
                            binding.processing_destination_identity)
               FROM storyos.project_policy_revisions AS policy
               JOIN storyos.external_contract_compatibility_decisions AS decision
                 ON (decision.owner_user_id, decision.project_id,
                     decision.external_compatibility_decision) =
                    (policy.owner_user_id, policy.project_id,
                     policy.external_compatibility_decision)
               JOIN storyos.project_external_use_binding_revisions AS binding
                 ON (binding.owner_user_id, binding.project_id,
                     binding.project_model_use_binding_revision) =
                    (decision.owner_user_id, decision.project_id,
                     decision.project_model_use_binding_revision)
               JOIN storyos.processing_destination_identity_evidence_revisions AS evidence
                 ON (evidence.owner_user_id, evidence.project_id,
                     evidence.processing_destination_identity, evidence.evidence_revision) =
                    (binding.owner_user_id, binding.project_id,
                     binding.processing_destination_identity, binding.evidence_revision)
               JOIN storyos.processing_destination_identities AS identity
                 ON (identity.owner_user_id, identity.project_id,
                     identity.processing_destination_identity) =
                    (evidence.owner_user_id, evidence.project_id,
                     evidence.processing_destination_identity)
              WHERE policy.owner_user_id = $1::text::uuid
                AND policy.project_id = $2::text::uuid
                AND policy.policy_revision = (
                      SELECT max(current.policy_revision)
                        FROM storyos.project_policy_revisions AS current
                       WHERE current.owner_user_id = policy.owner_user_id
                         AND current.project_id = policy.project_id
                    )",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)
}

/// The assistance record of a row of `read_assistance_row`.
pub(crate) fn assistance_record(
    row: &tokio_postgres::Row,
) -> Result<ProjectAssistanceRecord, ProjectReadError> {
    Ok(ProjectAssistanceRecord {
        availability: parse_availability(&row.get::<_, String>(0))
            .map_err(ProjectReadError::unavailable)?,
        revision: parse_u64(row.get::<_, String>(1)).map_err(ProjectReadError::unavailable)?,
        model_registration_revision: row.get(2),
        processing_destination_identity: row.get(3),
        processing_destination_identity_evidence_revision: parse_u64(row.get::<_, String>(4))
            .map_err(ProjectReadError::unavailable)?,
        project_model_use_binding_revision: row.get(5),
        grant_id: row.get(6),
        external_compatibility_decision: row.get(7),
        destination: DestinationKind::parse(row.get(/*idx*/ 8))
            .ok_or_else(|| ProjectReadError::unavailable(damaged("destination kind")))?,
        runtime_qualification: RuntimeQualification::parse(row.get(/*idx*/ 9))
            .ok_or_else(|| ProjectReadError::unavailable(damaged("runtime qualification")))?,
    })
}

fn damaged(field: &str) -> std::io::Error {
    std::io::Error::other(format!("Project assistance {field} is damaged"))
}

/// Inserts the next policy revision. `None` keeps the compatibility Decision of the prior one.
pub(crate) async fn insert_policy_revision(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    availability: AssistanceAvailability,
    revision: u64,
    decision: Option<&str>,
) -> Result<(), ProjectCommandError> {
    client
        .execute(
            "INSERT INTO storyos.project_policy_revisions
               (owner_user_id, project_id, policy_revision, availability, receipt_id,
                external_compatibility_decision)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4, $5::text::uuid,
                     COALESCE($6::text::uuid, (
                       SELECT prior.external_compatibility_decision
                         FROM storyos.project_policy_revisions AS prior
                        WHERE prior.owner_user_id = $1::text::uuid
                          AND prior.project_id = $2::text::uuid
                          AND prior.policy_revision = $3::text::numeric - 1)))",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &revision.to_string(),
                &availability_text(availability),
                &envelope.ids.receipt_id,
                &decision,
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(())
}

pub(crate) fn availability_text(availability: AssistanceAvailability) -> &'static str {
    match availability {
        AssistanceAvailability::Available => "available",
        AssistanceAvailability::Unavailable => "unavailable",
    }
}

pub(crate) fn parse_availability(value: &str) -> Result<AssistanceAvailability, std::io::Error> {
    match value {
        "available" => Ok(AssistanceAvailability::Available),
        "unavailable" => Ok(AssistanceAvailability::Unavailable),
        _ => Err(std::io::Error::other(
            "Project assistance availability is damaged",
        )),
    }
}

pub(crate) fn parse_u64(value: String) -> Result<u64, std::io::Error> {
    value
        .parse()
        .map_err(|_| std::io::Error::other("Project assistance revision is damaged"))
}
