/** A change in the manuscript. It can have a later Revision than the row of the conversation, for example after ⌘Z. */
export type ProposalFocus = { chapterId: string; proposalId: string; operationId: string; blockId: string };
