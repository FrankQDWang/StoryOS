import type {
  GetManuscriptTreeResponse, ProseChangeLocationInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProposalDestination } from "./proposal-navigation.ts";
import { OpenSymbol } from "./ui-symbols.tsx";
import { useReadOnlyTab } from "./read-only-line.tsx";

/** The sentence for the author of each reason of a refused location (issue 2527). */
const REFUSED_SENTENCES: Readonly<Record<string, string>> = {
  conflicting_reservation: "这段有待处理的建议，这次没有改。",
  changed_head: "写建议时正文有了改动，这次没有改。",
  unavailable_target: "写建议时正文有了改动，这次没有改。",
  stale_candidate: "写建议时正文有了改动，这次没有改。",
  group_precondition_failed: "同组的另一处没能改，这一处也没有改。",
};

/**
 * The change locations of one Proposal, and a return to the source Chapter. A location that StoryOS refused has a row
 * with its reason and no jump, and the numbers of the rows count only the locations with a Proposal (issue 2527).
 */
export function ProposalLocationLinks({ locations, tree, decided, sourceChapterId, onNavigate }: {
  locations: readonly ProseChangeLocationInspect[];
  tree?: GetManuscriptTreeResponse | undefined;
  /** The changes that the author decided on this page, `proposalId:operationId`: `locations` has an earlier state. */
  decided?: ReadonlySet<string> | undefined;
  sourceChapterId: string;
  onNavigate?: ((destination: ProposalDestination) => void) | undefined;
}) {
  const readOnly = useReadOnlyTab();
  return <div className="proposal-locations">
    {locations.map((location, index) => {
      const outcome = location.outcome;
      const chapter = tree?.volumes.flatMap(volume => volume.chapters)
        .find(item => item.chapter_id === location.chapter_id)?.title ?? "";
      if (outcome.kind === "refused") {
        return <p key={`${location.chapter_id}:${location.manuscript_block_id}`}>
          <span className="location-title">{`${chapter} · 没有改的一处`}</span>
          <span className="location-reason">{REFUSED_SENTENCES[outcome.reason] ?? "这一处这次没有改。"}</span></p>;
      }
      const place = locations.slice(0, index + 1)
        .filter(item => item.chapter_id === location.chapter_id && item.outcome.kind !== "refused").length;
      const title = `${chapter} · 第${place}处修改`;
      // A decided or closed change has no candidate in the manuscript, so its row starts no jump.
      const { current } = location;
      if (current !== null && (current.closure !== "open" || current.resolution !== "pending" || current.reservation_state !== "unresolved")
        || decided?.has(`${outcome.proposal_id}:${outcome.operation_id}`)) {
        return <p key={outcome.operation_id} data-proposal-location-closed={outcome.operation_id}>
          <span className="location-title">{title}</span>
          <span className="location-reason">{location.explanation}</span></p>;
      }
      return <p key={outcome.operation_id}><button type="button" className="proposal-location" disabled={readOnly}
        data-proposal-location={outcome.operation_id}
        onClick={() => onNavigate?.({ chapterId: location.chapter_id, focus: {
          proposalId: outcome.proposal_id, operationId: outcome.operation_id,
          blockId: location.manuscript_block_id,
        } })}><span className="location-title">{title}<OpenSymbol /></span>
          <span className="location-reason">{location.explanation}</span></button></p>;
    })}
    {locations.length > 0 ? <button type="button" data-proposal-return="" disabled={readOnly}
      onClick={() => onNavigate?.({ chapterId: sourceChapterId })}>回到原来的章节</button> : null}
  </div>;
}
