use crate::command_kind::CommandKind;
use crate::project_command_targets::project_command_kind;
use crate::release1_operation_table::registered_operations;

#[test]
fn each_project_scoped_command_of_the_operation_table_is_a_target() {
    let found = registered_operations()
        .filter_map(|registered| {
            let operation = registered.operation;
            project_command_kind(
                operation.method.as_str(),
                operation.path,
                operation.request_schema,
            )
            .map(|kind| (operation.operation_id, kind))
        })
        .collect::<Vec<_>>();

    assert!(
        found.iter().all(|(id, kind)| kind.as_str() == *id),
        "{found:?}"
    );
    assert_eq!(
        found.into_iter().map(|(_, kind)| kind).collect::<Vec<_>>(),
        [
            CommandKind::UpdateProject,
            CommandKind::DeleteProject,
            CommandKind::UpdateProjectAssistance,
            CommandKind::UpdateProjectInstruction,
            CommandKind::DeleteMemoryEntry,
            CommandKind::CreateEditorSession,
            CommandKind::CreateVolume,
            CommandKind::UpdateVolume,
            CommandKind::DeleteVolume,
            CommandKind::CreateChapter,
            CommandKind::UpdateChapter,
            CommandKind::DeleteChapter,
            CommandKind::SetCurrentChapter,
            CommandKind::ApplyAuthorEdit,
            CommandKind::AcceptProposal,
            CommandKind::RejectProposalOperations,
            CommandKind::WithdrawProposal,
            CommandKind::UndoLatestAuthorAction,
            CommandKind::CreateAgentRun,
            CommandKind::SteerAgentRun,
            CommandKind::PauseAgentRun,
            CommandKind::CancelAgentRun,
            CommandKind::ExportProjectArchive,
            CommandKind::ExportHumanReadableManuscript,
        ]
    );
}

#[test]
fn a_target_matches_its_method_route_template_and_request_schema_exactly() {
    let path = "/api/v1/projects/{project_id}/manuscript/author-edits";
    let schema = "storyos.command.apply-author-edit.request.v2";
    let create_project = registered_operations()
        .map(|registered| registered.operation)
        .find(|operation| operation.operation_id == CommandKind::CreateProject.as_str())
        .unwrap();

    assert_eq!(
        [
            project_command_kind("POST", path, schema),
            project_command_kind("PUT", path, schema),
            project_command_kind("POST", "/api/v1/projects/{project_id}", schema),
            project_command_kind("POST", path, "storyos.command.apply-author-edit.request.v1"),
            project_command_kind(
                create_project.method.as_str(),
                create_project.path,
                create_project.request_schema,
            ),
        ],
        [Some(CommandKind::ApplyAuthorEdit), None, None, None, None]
    );
}
