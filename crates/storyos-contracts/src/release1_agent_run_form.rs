//! The form of one createAgentRun request: a message, or a version of a turn (ADR 0138). The
//! fields of the request are optional on the wire, and this form gives the rule of the Server.

use serde::Deserialize;

use crate::release1_agent_run::{
    AssistanceWorkingTarget, AuthorMessage, ConversationSelection, CreateAgentRunInput,
    SkillPackageReference,
};

/// Reads an optional field that can be absent, but whose value cannot be null.
pub(crate) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// The form of one createAgentRun request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CreateAgentRunForm<'a> {
    /// A message of the author, with its Conversation and its place.
    Message {
        conversation: MessageConversation<'a>,
        author_message: &'a AuthorMessage,
        working_target: &'a AssistanceWorkingTarget,
        skill_selections: Option<&'a [SkillPackageReference]>,
    },
    /// A second answer to the turn of `run_id`, with the inputs of the first version of the turn.
    Version {
        conversation_id: &'a str,
        run_id: &'a str,
    },
}

/// The Conversation of a message: a new one, an existing one after its newest Run or after a
/// named Run, or a new one after a Run of another Conversation (a branch, ADR 0140).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MessageConversation<'a> {
    New,
    Branch {
        run_id: &'a str,
    },
    Existing {
        conversation_id: &'a str,
        after_run_id: Option<&'a str>,
    },
}

impl CreateAgentRunInput {
    /// The form of the request. `None`: its fields do not fit the kind of its Conversation
    /// selection, and the request has an invalid shape.
    pub fn form(&self) -> Option<CreateAgentRunForm<'_>> {
        let conversation = match &self.conversation {
            ConversationSelection::Version {
                conversation_id,
                run_id,
            } => {
                let empty = self.author_message.is_none()
                    && self.working_target.is_none()
                    && self.skill_selections.is_none();
                return empty.then_some(CreateAgentRunForm::Version {
                    conversation_id,
                    run_id,
                });
            }
            ConversationSelection::New {} => MessageConversation::New,
            ConversationSelection::Branch { run_id } => MessageConversation::Branch { run_id },
            ConversationSelection::Existing {
                conversation_id,
                after_run_id,
            } => MessageConversation::Existing {
                conversation_id,
                after_run_id: after_run_id.as_deref(),
            },
        };
        Some(CreateAgentRunForm::Message {
            conversation,
            author_message: self.author_message.as_ref()?,
            working_target: self.working_target.as_ref()?,
            skill_selections: self.skill_selections.as_deref(),
        })
    }
}
