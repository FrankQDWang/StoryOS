use std::env;
use std::process::ExitCode;

use storyos_adapter_postgres::{
    StorageActivationError, activate_release1_storage, packaged_storage_identity,
};

#[tokio::main]
async fn main() -> ExitCode {
    let mut arguments = env::args_os().skip(1);
    if let Some(argument) = arguments.next() {
        if argument == "--print-identity" && arguments.next().is_none() {
            println!("{}", packaged_storage_identity());
            return ExitCode::SUCCESS;
        }
        eprintln!("usage: storyos-storage [--print-identity]");
        return ExitCode::from(2);
    }
    match env::var("STORYOS_STORAGE_ADMIN_URL") {
        Ok(admin_url) => match activate_release1_storage(&admin_url).await {
            Ok(activation) => {
                println!("{activation}");
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("{error}");
                ExitCode::from(1)
            }
        },
        Err(_) => {
            eprintln!("{}", StorageActivationError::AdminUrlMissing);
            ExitCode::from(1)
        }
    }
}
