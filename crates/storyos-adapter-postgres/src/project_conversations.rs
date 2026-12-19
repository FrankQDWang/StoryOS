//! The reads of the Project Conversations of a Project (ADR 0094). Each read writes no row.

use storyos_application::{
    ConversationBranchPoint, ProjectConversationListItem, ProjectConversationReader,
    ProjectReadError, ProjectScope, StoredConversationRuns,
};
use storyos_core::AgentRunStatus;

use super::{PostgresProjectReader, read_error, set_scope};

fn status(token: &str) -> Result<AgentRunStatus, ProjectReadError> {
    AgentRunStatus::parse(token).ok_or_else(|| {
        ProjectReadError::unavailable(std::io::Error::other("the AgentRun status is invalid"))
    })
}

impl ProjectConversationReader for PostgresProjectReader {
    async fn read_project_conversations(
        &self,
        scope: &ProjectScope,
        limit: usize,
    ) -> Result<Option<Vec<ProjectConversationListItem>>, ProjectReadError> {
        let limit = i64::try_from(limit).map_err(ProjectReadError::unavailable)?;
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        set_scope(&transaction, scope).await?;
        let project = transaction
            .query_opt(
                "SELECT 1 FROM storyos.projects
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
            )
            .await
            .map_err(read_error)?;
        if project.is_none() {
            transaction.commit().await.map_err(read_error)?;
            return Ok(None);
        }
        // The first Run and the newest Run are the first and the last Run of the Conversation in
        // Run identity order. The Run before the first Run of a branch is the branch point.
        let rows = transaction
            .query(
                "SELECT conversation.conversation_id, conversation.first_author_message,
                        conversation.status,
                        to_char(conversation.first_at AT TIME ZONE 'UTC',
                                'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS first_run_created_at,
                        to_char(conversation.newest_at AT TIME ZONE 'UTC',
                                'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS newest_run_created_at,
                        branch.conversation_id::text AS branch_conversation_id,
                        branch.run_id::text AS branch_run_id
                   FROM (SELECT run.conversation_id::text AS conversation_id,
                                (array_agg(run.author_message ORDER BY run.run_id))[1]
                                  AS first_author_message,
                                (array_agg(run.predecessor_run_id ORDER BY run.run_id))[1]
                                  AS first_predecessor,
                                (array_agg(run.status::text ORDER BY run.run_id DESC))[1] AS status,
                                (array_agg(receipt.created_at ORDER BY run.run_id))[1] AS first_at,
                                (array_agg(receipt.created_at ORDER BY run.run_id DESC))[1] AS newest_at
                           FROM storyos.agent_runs AS run
                           JOIN storyos.domain_receipts AS receipt
                             ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                                (run.owner_user_id, run.project_id, run.receipt_id)
                          WHERE run.owner_user_id = $1::text::uuid
                            AND run.project_id = $2::text::uuid
                          GROUP BY run.conversation_id) AS conversation
                   LEFT JOIN storyos.agent_runs AS branch
                     ON (branch.owner_user_id, branch.project_id, branch.run_id) =
                        ($1::text::uuid, $2::text::uuid, conversation.first_predecessor)
                  ORDER BY conversation.newest_at DESC, conversation.conversation_id DESC
                  LIMIT $3",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &limit,
                ],
            )
            .await
            .map_err(read_error)?;
        transaction.commit().await.map_err(read_error)?;
        rows.iter()
            .map(|row| {
                Ok(ProjectConversationListItem {
                    conversation_id: row.get("conversation_id"),
                    label: row.get("first_author_message"),
                    first_run_created_at: row.get("first_run_created_at"),
                    newest_run_created_at: row.get("newest_run_created_at"),
                    newest_run_status: status(row.get("status"))?,
                    branched_from: row
                        .get::<_, Option<String>>("branch_conversation_id")
                        .zip(row.get::<_, Option<String>>("branch_run_id"))
                        .map(|(conversation_id, run_id)| ConversationBranchPoint {
                            conversation_id,
                            run_id,
                        }),
                })
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    async fn read_project_conversation(
        &self,
        scope: &ProjectScope,
        conversation_id: &str,
        through_run_id: Option<&str>,
        limit: usize,
    ) -> Result<Option<StoredConversationRuns>, ProjectReadError> {
        self.read_conversation_runs(scope, conversation_id, through_run_id, limit)
            .await
            .map_err(ProjectReadError::unavailable)
    }
}

#[cfg(test)]
#[path = "project_conversations_tests.rs"]
mod tests;
