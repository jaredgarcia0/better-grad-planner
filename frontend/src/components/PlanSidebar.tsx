import { useEffect, useState, type MouseEvent } from "react";
import type { User } from "../api/client";
import { useTheme } from "../theme";
import type { GraduationPlan } from "./PlanLibrary";
import { GraduationCapIcon } from "./GraduationCapIcon";

type PlanSidebarProps = {
  plans: GraduationPlan[];
  activePlanId: string | null;
  activeView: "planner" | "notes";
  user: Pick<User, "email">;
  onNavigate: (href: string) => void;
  onCreatePlan: () => void;
  onDeletePlan: (plan: GraduationPlan) => void;
  onSignOut: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onCloseSidebar: () => void;
};

function getInitials(email: string) {
  const accountName = email.split("@", 1)[0] ?? "";
  const parts = accountName.split(/[._-]+/).filter(Boolean);

  if (parts.length > 1) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }

  return accountName.slice(0, 2).toUpperCase() || "U";
}

function shouldHandleNavigation(event: MouseEvent<HTMLAnchorElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    event.currentTarget.target !== "_blank"
  );
}

export function PlanSidebar({
  plans,
  activePlanId,
  activeView,
  user,
  onNavigate,
  onCreatePlan,
  onDeletePlan,
  onSignOut,
  sidebarOpen,
  onToggleSidebar,
  onCloseSidebar,
}: PlanSidebarProps) {
  const [plansOpen, setPlansOpen] = useState(true);
  const [deleteCandidate, setDeleteCandidate] = useState<GraduationPlan | null>(null);
  const activePlan = plans.find((plan) => plan.id === activePlanId) ?? null;
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") onCloseSidebar();
    }

    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onCloseSidebar]);

  function handleNavigation(event: MouseEvent<HTMLAnchorElement>) {
    if (!shouldHandleNavigation(event)) return;

    event.preventDefault();
    onCloseSidebar();
    onNavigate(event.currentTarget.getAttribute("href") ?? "/plans");
  }

  return (
    <>
      <button
        className={`plan-sidebar__mobile-toggle${sidebarOpen ? " is-sidebar-open" : ""}`}
        type="button"
        aria-label={sidebarOpen ? "Hide navigation" : "Show navigation"}
        aria-expanded={sidebarOpen}
        aria-controls="grad-planner-sidebar"
        onClick={onToggleSidebar}
      >
        <span aria-hidden="true">{sidebarOpen ? "‹" : "☰"}</span>
      </button>
      <aside
        id="grad-planner-sidebar"
        className={`plan-sidebar${sidebarOpen ? " is-open" : ""}`}
        aria-label="Grad planner sidebar"
      >
      <div className="plan-sidebar__header">
        <a
          className="plan-sidebar__brand"
          href="/plans"
          onClick={handleNavigation}
          aria-label="Better Grad Planner plans"
        >
          <span className="plan-sidebar__brand-mark" aria-hidden="true">
            <GraduationCapIcon />
          </span>
          <span>Better Grad Planner</span>
        </a>
        <button
          className="plan-sidebar__close-button"
          type="button"
          aria-label="Close navigation"
          onClick={onCloseSidebar}
        >
          ×
        </button>
      </div>

      <nav className="plan-sidebar__nav" aria-label="Graduation plans">
        <section className="plan-sidebar__section">
          <button
            className="plan-sidebar__section-toggle"
            type="button"
            aria-expanded={plansOpen}
            aria-controls="plan-sidebar-plan-list"
            onClick={() => setPlansOpen((open) => !open)}
          >
            <span>Grad plans</span>
            <span
              className={`plan-sidebar__chevron${plansOpen ? " is-open" : ""}`}
              aria-hidden="true"
            >
              ▾
            </span>
          </button>

          {plansOpen && (
            <div id="plan-sidebar-plan-list" className="plan-sidebar__plans">
              {plans.length > 0 ? (
                <ul className="plan-sidebar__plan-list">
                  {plans.map((plan) => {
                    const isActivePlan = plan.id === activePlanId;
                    const plannerHref = `/plans/${plan.id}`;
                    const notesHref = `${plannerHref}/notes`;

                    return (
                      <li
                        className={`plan-sidebar__plan${isActivePlan ? " is-active-plan" : ""}`}
                        key={plan.id}
                      >
                        <div className="plan-sidebar__plan-row">
                          <a
                            className={`plan-sidebar__plan-link${
                              isActivePlan && activeView === "planner"
                                ? " is-active-view"
                                : ""
                            }`}
                            href={plannerHref}
                            onClick={handleNavigation}
                            aria-current={
                              isActivePlan && activeView === "planner"
                                ? "page"
                                : undefined
                            }
                          >
                            <span className="plan-sidebar__plan-name">
                              {plan.name}
                            </span>
                          </a>
                          <a
                            className="plan-sidebar__new-tab"
                            href={plannerHref}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open ${plan.name} in a new tab`}
                            title="Open plan in a new tab"
                          >
                            <span aria-hidden="true">↗</span>
                          </a>
                          <button
                            className="plan-sidebar__delete"
                            type="button"
                            onClick={() => setDeleteCandidate(plan)}
                            aria-label={`Delete ${plan.name}`}
                            title="Delete plan"
                          >
                            <span aria-hidden="true">⌫</span>
                          </button>
                        </div>

                        <a
                          className={`plan-sidebar__notes-link${
                            isActivePlan && activeView === "notes"
                              ? " is-active-view"
                              : ""
                          }`}
                          href={notesHref}
                          onClick={handleNavigation}
                          aria-current={
                            isActivePlan && activeView === "notes"
                              ? "page"
                              : undefined
                          }
                        >
                          <span aria-hidden="true">▤</span>
                          Notes
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="plan-sidebar__empty">No grad plans yet.</p>
              )}

              <button
                className="plan-sidebar__create-button"
                type="button"
                onClick={() => {
                  onCloseSidebar();
                  onCreatePlan();
                }}
              >
                <span aria-hidden="true">+</span>
                Create plan
              </button>
            </div>
          )}
        </section>

        {activePlan && (
          <div className="plan-sidebar__active-plan" aria-live="polite">
            <span>Current plan</span>
            <strong>{activePlan.name}</strong>
          </div>
        )}
      </nav>

      <div className="plan-sidebar__account">
        <div className="plan-sidebar__profile">
          <span className="plan-sidebar__avatar" aria-hidden="true">
            {getInitials(user.email)}
          </span>
          <div className="plan-sidebar__profile-copy">
            <strong>My account</strong>
            <span title={user.email}>{user.email}</span>
          </div>
        </div>
        <button
          className="plan-sidebar__theme-toggle"
          type="button"
          role="switch"
          aria-checked={theme === "dark"}
          onClick={toggleTheme}
        >
          <span>Dark mode</span>
          <span className="plan-sidebar__switch" aria-hidden="true" />
        </button>
        <button
          className="plan-sidebar__sign-out"
          type="button"
          onClick={() => {
            onCloseSidebar();
            onSignOut();
          }}
        >
          Sign out
          <span aria-hidden="true">↪</span>
        </button>
      </div>

      {deleteCandidate && (
        <div className="plan-delete-overlay" role="presentation">
          <div
            className="plan-delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="plan-delete-title"
            aria-describedby="plan-delete-description"
          >
            <p className="plan-delete-dialog__eyebrow">Delete plan</p>
            <h2 id="plan-delete-title">Delete “{deleteCandidate.name}”?</h2>
            <p id="plan-delete-description">
              This removes the plan and its planned courses from this workspace.
            </p>
            <div className="plan-delete-dialog__actions">
              <button
                className="plan-delete-dialog__cancel"
                type="button"
                onClick={() => setDeleteCandidate(null)}
              >
                Cancel
              </button>
              <button
                className="plan-delete-dialog__confirm"
                type="button"
                onClick={() => {
                  onDeletePlan(deleteCandidate);
                  setDeleteCandidate(null);
                }}
              >
                Delete plan
              </button>
            </div>
          </div>
        </div>
      )}
      </aside>
      {sidebarOpen && (
        <button
          className="plan-sidebar__backdrop"
          type="button"
          aria-label="Close navigation"
          onClick={onCloseSidebar}
        />
      )}
    </>
  );
}
