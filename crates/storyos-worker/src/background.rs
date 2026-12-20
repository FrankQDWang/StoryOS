use storyos_application::{BackgroundWork, ClaimedPassageIndex};

#[derive(Default)]
pub(super) struct Background {
    pub(super) index: Option<ClaimedPassageIndex>,
    permission: BackgroundWork,
}

impl Background {
    pub(super) fn observe(&mut self, permission: BackgroundWork) {
        if self.permission == permission {
            return;
        }
        self.permission = permission;
        match permission {
            BackgroundWork::Ready => tracing::info!("Worker background work resumed"),
            BackgroundWork::DeferredForCommand => {
                // A release write could compete with a later edit of the same row.
                if self.index.take().is_some() {
                    tracing::info!("Worker index step deferred for a command lock wait");
                } else {
                    tracing::info!("Worker background work deferred for a command lock wait");
                }
            }
        }
    }
}
