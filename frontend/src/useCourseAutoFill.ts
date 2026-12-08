import { useCallback, useEffect, useState } from "react";
import type { AutoFillProposal } from "./api/client";

type AutoFillWorkspace = {
  previewAutoFill: (planId: string) => Promise<AutoFillProposal>;
  applyAutoFill: (planId: string, expectedVersion?: string) => Promise<AutoFillProposal>;
};

function message(error: unknown) {
  return error instanceof Error ? error.message : "Auto-fill could not be completed. Please try again.";
}

/** Coordinates preview/apply state while the workspace serializes the write. */
export function useCourseAutoFill(planId: string | null, workspace: AutoFillWorkspace) {
  const [proposal, setProposal] = useState<AutoFillProposal | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);
  const [appliedCounts, setAppliedCounts] = useState<{ courses: number; slots: number } | null>(null);

  useEffect(() => {
    setProposal(null);
    setError(null);
    setApplied(false);
    setAppliedCounts(null);
  }, [planId]);

  const preview = useCallback(async () => {
    if (!planId) return;
    setLoading(true);
    setError(null);
    setApplied(false);
    setAppliedCounts(null);
    try {
      setProposal(await workspace.previewAutoFill(planId));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setLoading(false);
    }
  }, [planId, workspace]);

  const apply = useCallback(async () => {
    if (!planId) return;
    setLoading(true);
    setError(null);
    try {
      const counts = proposal && { courses: proposal.requiredCourses.length, slots: proposal.slots.length };
      setProposal(await workspace.applyAutoFill(planId, proposal?.version));
      setAppliedCounts(counts ?? null);
      setApplied(true);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setLoading(false);
    }
  }, [planId, workspace]);

  const dismiss = useCallback(() => {
    setProposal(null);
    setError(null);
    setApplied(false);
    setAppliedCounts(null);
  }, []);

  return { proposal, loading, error, applied, appliedCounts, preview, apply, dismiss };
}
