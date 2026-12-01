import { describe, expect, it, vi } from "vitest";
import { evaluateMergeGate } from "../src/review/merge-gate";
import { verifyFindingsAdversarially } from "../src/review/verifier";
import { ReviewParser } from "../src/robin/review-parser";

describe("ReviewParser + Merge Gate + Adversarial Verifier", () => {
  it("parses evidenceLevel and mergeBlocking and blocks only on substantiated defects", () => {
    const raw = JSON.stringify({
      summary: "Found a hook leak in AltTabHook.",
      high: [
        {
          file: "src/Helios.Launcher/Windows/AltTabHook.cs",
          line: 42,
          category: "win32_resource_leak",
          confidence: "high",
          evidenceLevel: "STATICALLY_VERIFIED",
          evidence: "Start() assigns _thread before SetWindowsHookEx succeeds.",
          mergeBlocking: true,
          description: "Failed hook installation leaves hook state marked active.",
          recommendation: "Assign _thread only after hook handle is non-zero.",
          codeSnippet: "",
        },
      ],
      medium: [],
      low: [],
      suggestions: [],
    });

    const parsed = ReviewParser.parse(raw);
    expect(parsed.high[0].evidenceLevel).toBe("STATICALLY_VERIFIED");
    expect(parsed.high[0].mergeBlocking).toBe(true);

    const gate = evaluateMergeGate(parsed, true);
    expect(gate.verdict).toBe("BLOCK");
    expect(gate.githubReviewEvent).toBe("REQUEST_CHANGES");
    expect(gate.checkConclusion).toBe("action_required");
  });

  it("downgrades SUSPECTED findings to REVIEW instead of auto-blocking merge", () => {
    const parsed = ReviewParser.parse(
      JSON.stringify({
        summary: "Uncertain edge case.",
        high: [
          {
            file: "src/Helios.Library/LibraryStore.cs",
            line: 12,
            category: "concurrency",
            confidence: "medium",
            evidenceLevel: "SUSPECTED",
            evidence: "Could not verify caller locking.",
            mergeBlocking: true,
            description: "Potential concurrent write.",
            recommendation: "Verify semaphore usage.",
            codeSnippet: "",
          },
        ],
        medium: [],
        low: [],
        suggestions: [],
      }),
    );

    const gate = evaluateMergeGate(parsed, true);
    expect(gate.verdict).toBe("REVIEW");
    expect(gate.githubReviewEvent).toBe("COMMENT");
    expect(gate.checkConclusion).toBe("neutral");
  });

  it("prunes false positives during adversarial verification", async () => {
    const parsed = ReviewParser.parse(
      JSON.stringify({
        summary: "Two candidate findings.",
        high: [
          {
            file: "a.cs",
            line: 10,
            category: "bug",
            confidence: "high",
            evidenceLevel: "STATICALLY_VERIFIED",
            evidence: "real bug",
            mergeBlocking: true,
            description: "Real null deref",
            recommendation: "Guard null",
            codeSnippet: "",
          },
        ],
        medium: [
          {
            file: "b.cs",
            line: 20,
            category: "style",
            confidence: "low",
            evidenceLevel: "SUSPECTED",
            evidence: "naming nit",
            mergeBlocking: false,
            description: "Prefer camelCase",
            recommendation: "Rename variable",
            codeSnippet: "",
          },
        ],
        low: [],
        suggestions: [],
      }),
    );

    const mockLlm = {
      chatCompletion: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          decisions: [
            { id: 0, keep: true, mergeBlocking: true, reason: "Verified null dereference" },
            { id: 1, keep: false, mergeBlocking: false, reason: "Cosmetic style nit" },
          ],
        }),
      }),
    };

    const verified = await verifyFindingsAdversarially(mockLlm, parsed, "+ var x = null;");
    expect(verified.prunedCount).toBe(1);
    expect(verified.review.high).toHaveLength(1);
    expect(verified.review.medium).toHaveLength(0);
  });
});
