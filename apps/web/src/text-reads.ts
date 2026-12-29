import { getChapter, getManuscriptTree, getProposal, listChapterOpenProposals } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { editorParagraphs } from "./chapter-copies.ts";
import type { TextReads } from "./texts-view.ts";

/** What the owner of the unsaved text reads of the Server, with the routes of the page. */
export function createTextReads(baseUrl: string, projectId: string): TextReads {
  const proposal = async (proposalId: string, fetchImpl: typeof fetch) =>
    (await getProposal({ baseUrl, projectId, proposalId, fetchImpl })).proposal;
  const list = async (chapterId: string, fetchImpl: typeof fetch) =>
    (await listChapterOpenProposals({ baseUrl, projectId, chapterId, fetchImpl })).proposals;
  return {
    async openBlocks(chapterId, fetchImpl) {
      const read = await Promise.all((await list(chapterId, fetchImpl)).map((entry) => proposal(entry.proposal_id, fetchImpl)));
      return new Set(read.flatMap(({ operations }) => operations.filter(({ resolution }) => resolution === "pending")
        .map((operation) => operation.manuscript_block_id)));
    },
    async candidate(target, fetchImpl) {
      const { closure, chapter_id: chapterId, operations, revision_id: revision } = await proposal(target.proposal_id, fetchImpl);
      const own = operations.find((operation) => operation.operation_id === target.operation_id && operation.resolution === "pending");
      if (closure !== "open" || own === undefined) return undefined;
      const heads = (await list(chapterId, fetchImpl)).map((entry) => entry.revision_id).sort();
      return { revision, heads, text: own.candidate_text };
    },
    async chapters(fetchImpl) {
      const tree = await getManuscriptTree({ baseUrl, projectId, fetchImpl });
      return new Set(tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id)));
    },
    blocks: async (chapterId, fetchImpl) =>
      editorParagraphs((await getChapter({ baseUrl, projectId, chapterId, fetchImpl })).chapter.current_revision.blocks),
  };
}
