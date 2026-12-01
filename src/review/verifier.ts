import type { LLMClient } from "../robin/llm-client";
import type { ReviewFinding, StructuredReview } from "../robin/review-parser";
import * as core from "../robin/logger";

export interface VerificationResult {
  review: StructuredReview;
  prunedCount: number;
}

const VERIFIER_SYSTEM_PROMPT = `You are an adversarial Evidence Verifier for an automated PR code reviewer.
Your ONLY job is to eliminate false positives, cosmetic nits, speculative "what-if" warnings, and claims contradicted by the diff.

For each candidate finding, decide whether to KEEP or DROP it:
- KEEP only if it identifies a concrete defect, security issue, contract mismatch, or regression directly supported by the diff/evidence.
- DROP if it is purely stylistic, speculative without a real failure path, already handled by surrounding code in the diff, or contradicts the diff.
- You may also downgrade \`mergeBlocking\` to \`false\` if a finding is real but not severe enough to block merging.

Return ONLY valid JSON matching:
{
  "decisions": [
    { "id": 0, "keep": true, "mergeBlocking": true, "reason": "short justification" }
  ]
}`;

/**
 * Lightweight adversarial verification pass (inspired by PR-AF & Helios Guardian).
 * Challenges proposed high/medium findings in a single fast LLM call to prune false positives
 * before posting comments to GitHub. Fails open (keeps findings) if the verifier call errors.
 */
export async function verifyFindingsAdversarially(
  llm: Pick<LLMClient, "chatCompletion">,
  review: StructuredReview,
  annotatedDiff: string,
): Promise<VerificationResult> {
  const candidates: Array<{ id: number; bucket: "high" | "medium"; finding: ReviewFinding }> = [];
  review.high.forEach((finding) => candidates.push({ id: candidates.length, bucket: "high", finding }));
  review.medium.forEach((finding) => candidates.push({ id: candidates.length, bucket: "medium", finding }));

  if (candidates.length === 0) {
    return { review, prunedCount: 0 };
  }

  const userPayload = [
    "## Candidate Findings to Challenge",
    JSON.stringify(
      candidates.map((c) => ({
        id: c.id,
        severity: c.bucket,
        file: c.finding.file ?? "",
        line: c.finding.line ?? null,
        category: c.finding.category,
        confidence: c.finding.confidence ?? "medium",
        evidenceLevel: c.finding.evidenceLevel ?? "SUSPECTED",
        evidence: c.finding.evidence ?? "",
        mergeBlocking: c.finding.mergeBlocking ?? c.bucket === "high",
        description: c.finding.description,
        recommendation: c.finding.recommendation,
      })),
      null,
      2,
    ),
    "",
    "## PR Diff (Untrusted Evidence)",
    "```diff",
    annotatedDiff.slice(0, 60_000),
    "```",
  ].join("\n");

  try {
    const { content } = await llm.chatCompletion(VERIFIER_SYSTEM_PROMPT, userPayload, false, {
      phase: "evidence-verifier",
    });

    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { review, prunedCount: 0 };
    const parsed = JSON.parse(jsonMatch[0]) as {
      decisions?: Array<{ id?: number; keep?: boolean; mergeBlocking?: boolean }>;
    };
    if (!Array.isArray(parsed.decisions)) return { review, prunedCount: 0 };

    const decisionMap = new Map<number, { keep: boolean; mergeBlocking?: boolean }>();
    for (const d of parsed.decisions) {
      if (typeof d.id === "number" && typeof d.keep === "boolean") {
        decisionMap.set(d.id, {
          keep: d.keep,
          mergeBlocking: typeof d.mergeBlocking === "boolean" ? d.mergeBlocking : undefined,
        });
      }
    }

    const keptHigh: ReviewFinding[] = [];
    const keptMedium: ReviewFinding[] = [];
    let prunedCount = 0;

    for (const c of candidates) {
      const decision = decisionMap.get(c.id);
      if (decision && !decision.keep) {
        prunedCount++;
        continue;
      }
      const updated: ReviewFinding = {
        ...c.finding,
        ...(decision?.mergeBlocking !== undefined ? { mergeBlocking: decision.mergeBlocking } : {}),
      };
      if (c.bucket === "high") keptHigh.push(updated);
      else keptMedium.push(updated);
    }

    core.info(`Evidence Verifier kept ${keptHigh.length + keptMedium.length}/${candidates.length} high/medium findings (pruned ${prunedCount}).`);
    return {
      review: {
        ...review,
        high: keptHigh,
        medium: keptMedium,
      },
      prunedCount,
    };
  } catch (err) {
    core.warning(`Evidence Verifier failed (${err instanceof Error ? err.message : String(err)}); keeping unverified findings.`);
    return { review, prunedCount: 0 };
  }
}
