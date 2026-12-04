use std::process::Command;

/// The listen command runs only after the check of the Storage Activation proof: with no database,
/// the binary stops at that check and prints no line of the command.
#[test]
fn the_listen_command_runs_only_after_the_storage_activation_check() {
    let output = Command::new(env!("CARGO_BIN_EXE_storyos-worker"))
        .args(["--listen", "1"])
        .env(
            "STORYOS_DATABASE_URL",
            "postgres://storyos_runtime@127.0.0.1:1/postgres",
        )
        .env_remove("STORYOS_LOG")
        .output()
        .expect("packaged storyos-worker should execute");
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert_eq!(
        (
            output.status.success(),
            String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr.contains(r#""stage":"storage_activation""#),
        ),
        (false, String::new(), true),
        "{stderr}"
    );
}
