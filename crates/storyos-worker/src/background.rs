use storyos_application::{BackgroundWork, ClaimedPassageIndex};

#[derive(Default)]
pub(super) struct Background {
    pub(super) index: Option<ClaimedPassageIndex>,
    permission: BackgroundWork,
}

impl Background {
    /// The store already reported the deferred request. Only the next claim can
    /// decide whether the wait still prevents a held index step.
    pub(super) fn request_deferred(&mut self) {
        self.permission = BackgroundWork::DeferredForCommand;
    }

    pub(super) fn observe(&mut self, permission: BackgroundWork) {
        let previous = std::mem::replace(&mut self.permission, permission);
        match permission {
            BackgroundWork::Ready if previous == BackgroundWork::DeferredForCommand => {
                tracing::info!("Worker background work can continue after a command lock wait");
            }
            BackgroundWork::Ready => (),
            BackgroundWork::DeferredForCommand => {
                // A release write could compete with a later edit of the same row.
                if self.index.take().is_some() {
                    tracing::info!("Worker index step deferred for a command lock wait");
                } else if previous == BackgroundWork::Ready {
                    tracing::info!("Worker background work deferred for a command lock wait");
                }
            }
        }
    }
}
