//! The reads of the Project Conversations of a Project (ADR 0094 section 10). Each read writes no
//! row.

use storyos_application::{
    ProjectConversationListItem, ProjectConversationReader, ProjectReadError, ProjectScope,
    StoredConversationRuns,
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
        // The first Run and the newest Run are the first and the last Run in Run identity order.
        let rows = transaction
            .query(
                "SELECT conversation_id, first_author_message, status,
                        to_char(first_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
                          AS first_run_created_at,
                        to_char(newest_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
                          AS newest_run_created_at
                   FROM (SELECT run.conversation_id::text AS conversation_id,
                                (array_agg(run.author_message ORDER BY run.run_id))[1]
                                  AS first_author_message,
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
                  ORDER BY newest_at DESC, conversation_id DESC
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
                })
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    async fn read_project_conversation(
        &self,
        scope: &ProjectScope,
        conversation_id: &str,
        limit: usize,
    ) -> Result<Option<StoredConversationRuns>, ProjectReadError> {
        self.read_conversation_runs(scope, conversation_id, limit)
            .await
            .map_err(ProjectReadError::unavailable)
    }
}

#[cfg(test)]
#[path = "project_conversations_tests.rs"]
mod tests;
