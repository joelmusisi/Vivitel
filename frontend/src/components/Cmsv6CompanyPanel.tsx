import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CMSV6_LEVEL_LABEL,
  cmsv6CompanyOptions,
  createCmsv6CompanyTree,
  getCmsv6Company,
  linkCmsv6Company,
  moveCmsv6SiteVehicles,
  unlinkCmsv6Company,
  type Cmsv6CompanyLevel,
  type Cmsv6CompanyState,
  type Cmsv6PlanStep
} from "../utils/cmsv6Company";

/**
 * Platform card section: the CMSV6 company this site's standalone cameras sit under.
 * Nothing is created on CMSV6 until the user clicks and confirms.
 */
export function Cmsv6CompanyPanel({ site, disabled }: { site: string; disabled?: boolean }) {
  const [state, setState] = useState<Cmsv6CompanyState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [pickId, setPickId] = useState("");
  const [topId, setTopId] = useState("");
  const [accept, setAccept] = useState<Partial<Record<Cmsv6CompanyLevel, number>>>({});

  const load = useCallback(
    async (top?: number | null) => {
      if (!site) return;
      setLoading(true);
      try {
        const result = await getCmsv6Company(top);
        setState(result ?? null);
        if (!result) setStatus("Could not read the CMSV6 company. Save & connect the platform login first.");
      } finally {
        setLoading(false);
      }
    },
    [site]
  );

  useEffect(() => {
    setState(null);
    setStatus("");
    setPickId("");
    setTopId("");
    setAccept({});
    void load();
  }, [load]);

  const options = useMemo(() => cmsv6CompanyOptions(state?.companies ?? []), [state?.companies]);
  const steps: Cmsv6PlanStep[] = state?.plan?.steps ?? [];
  const needsChoice = steps.filter((step) => step.status === "suggested" || step.status === "ambiguous");
  const needsTop = steps.some((step) => step.status === "choose-top");
  const createReady = steps.length > 0 && !needsTop && needsChoice.every((step) => accept[step.level]);
  const link = state?.link ?? null;
  const pathLabel = (state?.path ?? []).map((node) => node.name).join(" → ");

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error: any) {
      setStatus(String(error?.message || "CMSV6 request failed."));
    } finally {
      setBusy(false);
    }
  };

  const stepText = (step: Cmsv6PlanStep) => {
    const head = `${CMSV6_LEVEL_LABEL[step.level]} "${step.name}"`;
    if (step.status === "registered") return `${head}: already linked (#${step.companyId})`;
    if (step.status === "suggested") return `${head}: CMSV6 has a company with this name. Confirm it is the same one.`;
    if (step.status === "ambiguous") return `${head}: CMSV6 has several companies with this name. Pick one.`;
    if (step.status === "choose-top") return `${head}: choose the top company it goes under.`;
    return `${head}: will be created`;
  };

  if (!site) return null;

  return (
    <div className="cms808-company">
      <h3>CMSV6 company</h3>
      <p>
        Each VIVI site maps to its own CMSV6 company, under a "{state?.rootName || "VIVI"}" root company that mirrors
        dealer → organisation → database → site. The site's standalone cameras sit under that company.
      </p>
      {pathLabel ? <small>VIVI path: {pathLabel}</small> : null}
      <label>
        Linked company
        <input
          type="text"
          readOnly
          value={
            loading
              ? "Loading…"
              : link
                ? `${link.companyName || "(no name)"} · #${link.companyId} (${link.origin === "created" ? "created by VIVI" : "linked"})`
                : "Not linked"
          }
        />
        {link && state?.linkVisible === false ? (
          <small>This company is not visible to the saved CMSV6 login any more. Link another one.</small>
        ) : null}
      </label>
      {state?.listError ? <small>{state.listError}</small> : null}
      {state && !state.canManage ? <small>Asset edit rights on this site are needed to change its CMSV6 company.</small> : null}

      {state?.canManage ? (
        <>
          <label>
            Link existing company
            <select value={pickId} disabled={busy || disabled || !options.length} onChange={(event) => setPickId(event.target.value)}>
              <option value="">Choose a company…</option>
              {options.map((row) => (
                <option key={row.id} value={String(row.id)}>
                  {row.label}
                </option>
              ))}
            </select>
            <small>Supplier batch companies are listed too; pick one only if this site really belongs there.</small>
          </label>

          {steps.length && !(link && steps.every((step) => step.status === "registered")) ? (
            <div className="cms808-company-plan">
              <strong>Create under VIVI root</strong>
              {needsTop ? (
                <label>
                  Top company
                  <select
                    value={topId}
                    disabled={busy || disabled}
                    onChange={(event) => {
                      setTopId(event.target.value);
                      setAccept({});
                      void load(Number(event.target.value) || null);
                    }}
                  >
                    <option value="">Choose…</option>
                    {(state.plan?.topCandidates ?? []).map((row) => (
                      <option key={row.id} value={String(row.id)}>
                        {row.name} · #{row.id}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <ul>
                {steps.map((step) => (
                  <li key={step.level}>
                    {stepText(step)}
                    {step.status === "suggested" || step.status === "ambiguous" ? (
                      <select
                        value={String(accept[step.level] ?? "")}
                        disabled={busy || disabled}
                        onChange={(event) => setAccept((current) => ({ ...current, [step.level]: Number(event.target.value) || undefined }))}
                      >
                        <option value="">Not confirmed</option>
                        {step.candidates.map((row) => (
                          <option key={row.id} value={String(row.id)}>
                            Use {row.name} · #{row.id}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="cms808-actions">
            <button
              type="button"
              className="remote-access-action"
              disabled={busy || disabled || !pickId}
              onClick={() =>
                void run(async () => {
                  const chosen = options.find((row) => String(row.id) === pickId);
                  if (!window.confirm(`Link ${site} to CMSV6 company ${chosen?.label.trim() ?? pickId}?`)) return;
                  const result = await linkCmsv6Company(Number(pickId));
                  setStatus(result?.ok ? `${site} is linked to CMSV6 company #${pickId}.` : result?.error || "Could not link the company.");
                  if (result?.ok) await load(Number(topId) || null);
                })
              }
            >
              Link existing company
            </button>
            <button
              type="button"
              className="remote-access-action"
              disabled={busy || disabled || !createReady}
              title={createReady ? "" : "Confirm the highlighted matches first"}
              onClick={() =>
                void run(async () => {
                  const lines = steps.map((step) =>
                    step.status === "registered"
                      ? `Keep ${CMSV6_LEVEL_LABEL[step.level]} "${step.name}" (#${step.companyId})`
                      : accept[step.level]
                        ? `Link ${CMSV6_LEVEL_LABEL[step.level]} "${step.name}" to #${accept[step.level]}`
                        : `Create ${CMSV6_LEVEL_LABEL[step.level]} "${step.name}"`
                  );
                  if (!window.confirm(`Create the CMSV6 companies for ${site}?\n\n${lines.join("\n")}`)) return;
                  const result = await createCmsv6CompanyTree(accept, Number(topId) || null);
                  if (result?.ok) {
                    const made = (result.steps ?? []).filter((step) => step.action === "created").length;
                    setStatus(`${site} now has CMSV6 company #${result.link?.companyId}. ${made} compan${made === 1 ? "y" : "ies"} created.`);
                  } else {
                    const hint =
                      result?.code === "no-permission" || result?.code === "already-exists" || result?.code === "created-no-id"
                        ? " You can pick the company under Link existing company."
                        : "";
                    setStatus(`${result?.error || "Could not create the CMSV6 companies."}${hint}`);
                    if (result?.candidates?.length) setPickId(String(result.candidates[0].id));
                  }
                  await load(Number(topId) || null);
                })
              }
            >
              Create under VIVI root
            </button>
            <button
              type="button"
              className="remote-access-action"
              disabled={busy || disabled || !link}
              title="Move this site's standalone cameras under its CMSV6 company"
              onClick={() =>
                void run(async () => {
                  const preview = await moveCmsv6SiteVehicles(false);
                  if (!preview?.ok) {
                    setStatus(preview?.error || "Could not read the site's CMSV6 vehicles.");
                    return;
                  }
                  const moves = preview.moves ?? [];
                  if (!moves.length) {
                    setStatus(`All of ${site}'s cameras are already under ${preview.companyName}.`);
                    return;
                  }
                  const list = moves.map((move) => `${move.vehiIdno} (device ${move.devIdno})`).join("\n");
                  if (!window.confirm(`Move these cameras under CMSV6 company "${preview.companyName}"?\n\n${list}`)) return;
                  const done = await moveCmsv6SiteVehicles(true);
                  const failed = done?.failed ?? [];
                  setStatus(
                    `Moved ${done?.moved?.length ?? 0} camera(s) under ${preview.companyName}.${failed.length ? ` Not moved: ${failed.map((row) => `${row.vehiIdno} (${row.message})`).join(", ")}.` : ""}`
                  );
                })
              }
            >
              Move site cameras into this company
            </button>
            <button
              type="button"
              className="remote-access-action"
              disabled={busy || disabled || !link}
              title="Forget the link in VIVI. Nothing is changed or deleted on CMSV6."
              onClick={() =>
                void run(async () => {
                  if (!window.confirm(`Unlink ${site} from CMSV6 company #${link?.companyId}? Nothing is deleted on CMSV6.`)) return;
                  const result = await unlinkCmsv6Company();
                  setStatus(result?.ok ? `${site} is no longer linked to a CMSV6 company.` : result?.error || "Could not unlink.");
                  await load(Number(topId) || null);
                })
              }
            >
              Unlink
            </button>
          </div>
        </>
      ) : null}
      {status ? <small role="status">{status}</small> : null}
    </div>
  );
}
