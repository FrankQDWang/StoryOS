use super::*;

#[test]
fn the_command_digest_has_the_first_titles_only_when_the_request_has_them() {
    let digest = |first_chapter: Option<contracts::FirstChapterInput>| {
        create_project_command_digest(
            "018f0000-0000-7001-8000-000000000002",
            &contracts::CreateProjectInput {
                title: "Novel".to_owned(),
                first_chapter,
                client_contract_revision: "client-1".to_owned(),
                security_policy_revision: "policy-1".to_owned(),
                correlation_id: "018f0000-0000-7001-8000-000000000001".to_owned(),
            },
        )
    };
    let expected = |hex: &str| format!("sha256:{}:{hex}", contracts::CREATE_PROJECT_DIGEST_PROFILE);
    assert_eq!(
        digest(None),
        expected("f658dbccf80be0935e902b19917231799f01f17d568c11e90f83d0992ecc82e0")
    );
    assert_eq!(
        digest(Some(contracts::FirstChapterInput {
            volume_title: "第一卷".to_owned(),
            chapter_title: "第一章".to_owned(),
        })),
        expected("2b296924a0fb94ed9fe5ea41d80a023f77f26a1b05db67b637a57f5ce478deaf")
    );
}
