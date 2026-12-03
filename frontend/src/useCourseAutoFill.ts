import { useCallback, useEffect, useState } from "react";
import type { AutoFillProposal } from "./api/client";

type AutoFillWorkspace = {
  previewAutoFill: (planId: string) => Promise<AutoFillProposal>;
  applyAutoFill: (planId: string) => Promise<AutoFillProposal>;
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

  useEffect(() => {
    setProposal(null);
    setError(null);
    setApplied(false);
  }, [planId]);

  const preview = useCallback(async () => {
    if (!planId) return;
    setLoading(true);
    setError(null);
    setApplied(false);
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
      setProposal(await workspace.applyAutoFill(planId));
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
  }, []);

  return { proposal, loading, error, applied, preview, apply, dismiss };
}
