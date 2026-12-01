import type { ReviewFinding, StructuredReview } from "../robin/review-parser";

export type MergeVerdict = "PASS" | "REVIEW" | "BLOCK";

export interface MergeGateDecision {
  verdict: MergeVerdict;
  githubReviewEvent: "COMMENT" | "REQUEST_CHANGES";
  checkConclusion: "success" | "neutral" | "action_required";
  blockingCount: number;
  reason: string;
}

const SUBSTANTIATED_EVIDENCE = new Set([
  "STATICALLY_VERIFIED",
  "DOCUMENTATION_CONFIRMED",
  "COMPILER_CONFIRMED",
]);

/**
 * Deterministic merge gate inspired by Helios Guardian:
 * - Only substantiated High findings (or explicitly `mergeBlocking` High/Medium findings
 *   with verified evidence and non-low confidence) can produce `BLOCK`.
 * - Unverified/SUSPECTED or Medium findings produce `REVIEW`.
 * - Clean reviews or low/suggestion-only reviews produce `PASS`.
 */
export function evaluateMergeGate(
  review: StructuredReview,
  enforceMergeGate: boolean,
): MergeGateDecision {
  const isSubstantiated = (f: ReviewFinding): boolean => {
    if (f.confidence === "low") return false;
    if (!f.evidenceLevel) return true; // Backwards-compatible when model omits evidenceLevel
    return SUBSTANTIATED_EVIDENCE.has(f.evidenceLevel);
  };

  const blockingFindings = [
    ...review.high.filter((f) => f.mergeBlocking !== false && isSubstantiated(f)),
    ...review.medium.filter((f) => f.mergeBlocking === true && isSubstantiated(f)),
  ];

  if (blockingFindings.length > 0) {
    return {
      verdict: "BLOCK",
      githubReviewEvent: enforceMergeGate ? "REQUEST_CHANGES" : "COMMENT",
      checkConclusion: enforceMergeGate ? "action_required" : "neutral",
      blockingCount: blockingFindings.length,
      reason: `${blockingFindings.length} substantiated blocking finding(s) require resolution before merge.`,
    };
  }

  const reviewFindings = review.high.length + review.medium.length;
  if (reviewFindings > 0) {
    return {
      verdict: "REVIEW",
      githubReviewEvent: "COMMENT",
      checkConclusion: "neutral",
      blockingCount: 0,
      reason: `${reviewFindings} finding(s) flagged for human review (none automatically merge-blocking).`,
    };
  }

  return {
    verdict: "PASS",
    githubReviewEvent: "COMMENT",
    checkConclusion: "success",
    blockingCount: 0,
    reason: "No blocking or high-risk defects found.",
  };
}
