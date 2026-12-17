// The project (GitLab) or repository (GitHub) the panel's tabs read, as the
// toolbar's first control (#2179).
//
// A button that names the current one by its own name — its whole path in
// the tooltip and in its accessible name, so acme/api and acme-forks/api still
// read apart — or "All projects" where the tab reads across them.
// It opens a popover the way the radio's filters do (AnchoredPopover, with
// RadioFilter's combobox-and-listbox keys): a search the forge answers, so a
// project on the fourth page is one word away; "All projects" first where the
// tab allows it; then Recent, up to three with activity this week, and every
// other project the token can see, with how many there are; each one its path
// over when it last moved; the current one checked; Load more for the next
// page. A search answers in one list, without the groups.
//
// PORTALLED INTO ITS OWN SPAN, AND HUNG OFF IT. The panel lives in the
// integrations host's modal, so the popover is drawn inside that dialog —
// under its aria-modal boundary and above its scrim — rather than on <body>,
// where the modal would cover it and a screen reader would treat it as outside
// the dialog. The span is also what it is anchored to, and the popover is
// start-aligned with it, so the list opens under the button, the way a select
// does, instead of running out of the panel's left edge.
//
// ONE ORGANIZATION AT A TIME, on the search row. A small button at the row's
// right end names the current choice — "All organizations" (GitHub) or "All
// groups" (GitLab) until one is picked — and opens a short list in place of
// the projects: the account's own namespace first, then the organizations
// alphabetically. With one picked, the popover lists only its projects, search
// included, and its first line says how many of them are private and how many
// there are, as the forge counts them. The choice is kept by RepoPicker, so it
// outlives the popover being closed; the tabs read what they read.
//
// ESCAPE IS ANSWERED HERE as well as by the deck's dismiss stack, and stopped,
// so one press closes the popover and never the modal under it, whichever
// listener hears it first.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ForgeOrg, ForgeRepo, Page } from "../../forge-types";
import { forgeNouns } from "../../forge-types";
import { allOrgsLabel, allReposLabel, orgCountsWords, orgListKey, repoGroups, repoNounPlural, splitRepoPath } from "../../forge-lists";
import { useT } from "../../i18n";
import { formatNumber } from "../../i18n/format";
import { useForgePages, useForgeRead } from "../../use-forge-read";
import AnchoredPopover from "../AnchoredPopover";
import { CheckGlyph } from "../integration-glyphs";
import { ChevronGlyph } from "./ForgeGlyphs";
import { useForge } from "./ForgeContext";
import { AgoIn, ListEnd, LoadingRows, ReadFailure } from "./ForgeParts";

interface Props {
  value: string | null;
  allowAll: boolean;
  onChange: (repo: string | null) => void;
}

export default function RepoPicker({ value, allowAll, onChange }: Props) {
  const { kind } = useForge();
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  // Kept here, not in the popover: closing and reopening it keeps the choice.
  const [org, setOrg] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const nouns = forgeNouns(kind, t);
  const noun = nouns.repo;
  const shown = value ?? (allowAll ? allReposLabel(kind, t) : t("forge.repo.choose", { repo: nouns.repoLc }));
  const parts = value ? splitRepoPath(value) : null;

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);

  return (
    <span className="fgl-repo" id={`${id}-layer`}>
      <button
        ref={trigger}
        id={`${id}-trigger`}
        type="button"
        className="btn fgl-repo-trigger"
        aria-label={t("forge.repo.aria", { repo: noun, shown })}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={value ?? undefined}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); }
        }}
      >
        <RepoGlyph />
        {parts
          ? <span className="fgl-repo-path"><span className="fgl-repo-name">{parts.name}</span></span>
          : <span className="fgl-repo-all">{shown}</span>}
        <ChevronGlyph />
      </button>
      {open && (
        <AnchoredPopover
          anchorId={`${id}-layer`}
          portalRootId={`${id}-layer`}
          id={`${id}-popup`}
          className="fgl-repo-pop"
          align="start"
          role="dialog"
          labelledBy={`${id}-trigger`}
          onClose={close}
        >
          <RepoOptions value={value} allowAll={allowAll} org={org} onOrg={setOrg} onPick={repo => { onChange(repo); close(); }} onEscape={close} />
        </AnchoredPopover>
      )}
    </span>
  );
}

type Option = { value: string | null; repo: ForgeRepo | null };
type Section = { key: "top" | "org" | "recent" | "rest"; head: string | null; count: number | string | null; options: Option[] };

export function RepoOptions({ value, allowAll, org, onOrg, onPick, onEscape }: {
  value: string | null; allowAll: boolean; org: string | null; onOrg: (org: string | null) => void;
  onPick: (repo: string | null) => void; onEscape: () => void;
}) {
  const { kind, api, scope, refresh } = useForge();
  const t = useT();
  const id = useId();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const orgTrigger = useRef<HTMLButtonElement>(null);
  const plural = repoNounPlural(kind, t);

  // The forge searches; one request per pause in typing, not per key.
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  // The organizations load when the popover opens, and only then. A forge that
  // will not list them leaves the control out rather than failing the popover.
  const orgsRead = useForgeRead<Page<ForgeOrg>>(api, scope, "orgs", {}, refresh);
  const orgList = orgsRead.data?.items ?? [];
  const [orgOpen, setOrgOpen] = useState(false);
  const [orgActive, setOrgActive] = useState(0);
  const currentOrg = org ? orgList.find(o => o.path === org) ?? null : null;
  const orgShown = org ? orgName(currentOrg ?? { path: org, name: org, personal: false }) : allOrgsLabel(kind, t);

  const repos = useForgePages<ForgeRepo>(api, scope, "repos", { search: search || undefined, org: org ?? undefined }, refresh);
  const items = repos.data?.items;
  const total = repos.data?.total ?? null;
  // The sections in the order they are drawn; the keys walk them as one list.
  const sections = useMemo<Section[]>(() => {
    const of = (list: ForgeRepo[]): Option[] => list.map(r => ({ value: r.path, repo: r }));
    if (search) return [{ key: "rest", head: null, count: null, options: of(items ?? []) }];
    const out: Section[] = [];
    if (allowAll) out.push({ key: "top", head: null, count: null, options: [{ value: null, repo: null }] });
    const { recent, rest } = repoGroups(items ?? [], Date.now());
    // The current project stays in reach before the page that holds it loads
    // (not inside an organization, which it may not belong to).
    const current: Option[] = !org && value && items && !items.some(r => r.path === value) ? [{ value, repo: null }] : [];
    const recentOptions = [...current, ...of(recent)];
    if (org) {
      // The organization's own counts, from the forge — not counted from the pages loaded.
      const counts = orgCountsWords(repos.data?.privateTotal, total, t);
      out.push({ key: "org", head: orgShown, count: counts, options: [] });
    }
    if (recentOptions.length) out.push({ key: "recent", head: t("forge.repos.recent"), count: null, options: recentOptions });
    if (rest.length) {
      out.push(org
        ? { key: "rest", head: t("forge.repos.older"), count: null, options: of(rest) }
        : { key: "rest", head: t("forge.repos.allSeen"), count: total ?? (repos.data?.next ? null : (items ?? []).length), options: of(rest) });
    }
    return out;
  }, [allowAll, search, value, org, orgShown, items, total, repos.data?.next, repos.data?.privateTotal, t]);
  const options = useMemo(() => sections.flatMap(s => s.options), [sections]);

  // A new answer starts on the current project when it is there, else on the
  // top; Load more keeps the place.
  const [active, setActive] = useState(0);
  const answered = items != null;
  useEffect(() => {
    setActive(Math.max(0, options.findIndex(o => o.value === value)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, answered, org]);
  const index = Math.min(active, options.length - 1);

  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, options.length]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = options.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (n) setActive((Math.max(0, index) + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : Math.max(0, n - 1));
    } else if (e.key === "Enter" && index >= 0 && options[index]) {
      e.preventDefault();
      onPick(options[index].value);
    }
  };

  const chooseOrg = (path: string | null) => {
    setOrgOpen(false);
    if (path !== org) onOrg(path);
    input.current?.focus({ preventScroll: true });
  };
  const closeOrgs = () => {
    setOrgOpen(false);
    orgTrigger.current?.focus({ preventScroll: true });
  };
  const openOrgs = () => {
    setOrgActive(Math.max(0, (org ? orgList.findIndex(o => o.path === org) : -1) + 1));
    setOrgOpen(true);
  };
  const showOrgs = orgList.length > 1 || org != null;

  const typing = query.trim() !== search;
  const phase = items == null ? (repos.error ? "failed" : "loading") : options.length ? "rows" : "empty";

  return (
    <div
      className="fgl-repo-body"
      onKeyDown={e => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onEscape();
      }}
    >
      <div className="fgl-repo-searchrow">
        <label className="fgl-repo-search">
          <span className="fg-sr">{t("forge.repo.search", { repos: plural })}</span>
          <SearchGlyph />
          <input
            ref={input}
            className="ap-manage-input"
            role="combobox"
            placeholder={t("forge.repo.find", { repo: forgeNouns(kind, t).repoLc })}
            autoComplete="off"
            spellCheck={false}
            value={query}
            aria-expanded={options.length > 0}
            aria-autocomplete="list"
            aria-controls={`${id}-options`}
            aria-activedescendant={phase === "rows" && index >= 0 ? `${id}-option-${index}` : undefined}
            aria-busy={typing || repos.loading}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
        {showOrgs && (
          <OrgControl
            triggerRef={orgTrigger}
            id={`${id}-orgs`}
            shown={orgShown}
            open={orgOpen}
            onToggle={() => (orgOpen ? closeOrgs() : openOrgs())}
            onOpen={openOrgs}
          />
        )}
      </div>
      {orgOpen && (
        <OrgList id={`${id}-orgs`} orgs={orgList} value={org} active={orgActive} onActive={setOrgActive} onPick={chooseOrg} onClose={closeOrgs} onLeave={() => setOrgOpen(false)} />
      )}
      <div ref={list} className="fgl-repo-scroll" hidden={orgOpen}>
        {repos.error && items && <ReadFailure error={repos.error} onRetry={repos.reload} compact />}
        {phase === "loading" && <LoadingRows variant="lines" rows={4} label={t("forge.loadingNoun", { noun: plural })} />}
        {phase === "failed" && repos.error && <ReadFailure error={repos.error} onRetry={repos.reload} />}
        {phase === "empty" && (
          <p className="fgl-repo-none" role="status">{search ? t("forge.noMatch", { noun: plural, query: search }) : t("forge.repos.none", { repos: plural })}</p>
        )}
        <div id={`${id}-options`} className="fgl-repo-options" role="listbox" aria-label={forgeNouns(kind, t).repo} hidden={phase !== "rows"}>
          {phase === "rows" && sections.map((section, s) => {
            const first = sections.slice(0, s).reduce((n, x) => n + x.options.length, 0);
            const rows = section.options.map((o, j) => {
              const i = first + j;
              return (
                <RepoOption
                  key={o.value ?? "(all)"}
                  id={`${id}-option-${i}`}
                  option={o}
                  selected={o.value === value}
                  active={i === index}
                  onHover={() => { if (i !== index) setActive(i); }}
                  onPick={() => onPick(o.value)}
                />
              );
            });
            if (!section.head) return <div key={section.key} className="fgl-repo-group-rows">{rows}</div>;
            return (
              <div key={section.key} className="fgl-repo-group-rows" role="group" aria-labelledby={`${id}-${section.key}`}>
                <div id={`${id}-${section.key}`} className="fgl-repo-head" role="presentation">
                  {section.head}
                  {section.count != null && <span className="fgl-repo-head-count">{typeof section.count === "number" ? formatNumber(section.count, 0) : section.count}</span>}
                </div>
                {rows}
              </div>
            );
          })}
        </div>
        {repos.data && (
          <ListEnd pages={repos} label={t("forge.repo.more", { repos: plural })} />
        )}
      </div>
    </div>
  );
}

/** How an organization reads: its name, or the login for the account's own namespace. */
function orgName(o: ForgeOrg): string {
  return o.personal ? o.path : o.name || o.path;
}

/** The small button at the search row's right end: the current choice, and the list it opens. */
function OrgControl({ triggerRef, id, shown, open, onToggle, onOpen }: {
  triggerRef: RefObject<HTMLButtonElement>; id: string; shown: string; open: boolean; onToggle: () => void; onOpen: () => void;
}) {
  const { kind } = useForge();
  const t = useT();
  return (
    <button
      ref={triggerRef}
      type="button"
      className="btn fgl-org-trigger"
      aria-label={t("forge.org.aria", { org: forgeNouns(kind, t).org, shown })}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      title={shown}
      onClick={onToggle}
      onKeyDown={e => {
        if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); onOpen(); }
      }}
    >
      <span className="fgl-org-label">{shown}</span>
      <ChevronGlyph />
    </button>
  );
}

/**
 * The organizations, as a listbox with the keys the project list has: the
 * arrows (wrapping), Home and End, Enter. It takes focus when it opens and
 * answers Escape itself — stopped here, so one press closes this list and
 * never the popover or the dialog under it.
 */
export function OrgList({ id, orgs, value, active, onActive, onPick, onClose, onLeave }: {
  id: string; orgs: ForgeOrg[]; value: string | null; active: number; onActive: (i: number) => void;
  onPick: (org: string | null) => void; onClose?: () => void; onLeave?: () => void;
}) {
  const { kind } = useForge();
  const t = useT();
  const nouns = forgeNouns(kind, t);
  const box = useRef<HTMLDivElement>(null);
  const choices: { path: string | null; label: string; personal: boolean }[] = [
    { path: null, label: allOrgsLabel(kind, t), personal: false },
    ...orgs.map(o => ({ path: o.path, label: orgName(o), personal: o.personal })),
  ];
  const at = Math.min(Math.max(active, 0), choices.length - 1);

  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    box.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);

  return (
    <div
      ref={box}
      id={id}
      className="fgl-org-list"
      role="listbox"
      tabIndex={-1}
      aria-label={nouns.org}
      aria-activedescendant={`${id}-org-${at}`}
      onBlur={e => {
        // Focus left for somewhere other than the button that opened the list.
        const next = e.relatedTarget as Element | null;
        if (next && next.getAttribute("aria-controls") === id) return;
        if (!box.current?.contains(next)) onLeave?.();
      }}
      onKeyDown={e => {
        const step = orgListKey(e.key, at, choices.length);
        if (!step) return;
        e.preventDefault();
        if (step.kind === "close") {
          e.stopPropagation();
          onClose?.();
        } else if (step.kind === "move") {
          e.stopPropagation();
          onActive(step.index);
        } else {
          e.stopPropagation();
          onPick(choices[step.index].path);
        }
      }}
    >
      {choices.map((c, i) => (
        <div
          key={c.path ?? "(all)"}
          id={`${id}-org-${i}`}
          role="option"
          className="fgl-org-option"
          aria-selected={c.path === value}
          data-active={i === at}
          onMouseDown={e => e.preventDefault()}
          onPointerMove={() => { if (i !== at) onActive(i); }}
          onClick={() => onPick(c.path)}
        >
          <span className="fgl-org-text">
            <span className="fgl-org-name">{c.label}</span>
            {c.personal && <span className="fgl-org-note">{t("forge.org.personal")}</span>}
          </span>
          <span className="fgl-repo-check" aria-hidden="true">{c.path === value && <CheckGlyph />}</span>
        </div>
      ))}
    </div>
  );
}

function RepoOption({ id, option, selected, active, onHover, onPick }: {
  id: string; option: Option; selected: boolean; active: boolean; onHover: () => void; onPick: () => void;
}) {
  const { kind } = useForge();
  const t = useT();
  return (
    <button
      id={id}
      type="button"
      role="option"
      tabIndex={-1}
      className="fgl-repo-option"
      aria-selected={selected}
      data-active={active}
      onPointerMove={onHover}
      onClick={onPick}
    >
      <span className="fgl-repo-option-text">
        {option.value
          ? <>
              <span className="fgl-repo-option-name">{option.value}</span>
              {option.repo && (option.repo.archived || option.repo.lastActivityAt != null) && (
                <span className="fgl-repo-option-when">
                  {option.repo.archived && t("forge.badge.archived")}
                  {option.repo.archived && option.repo.lastActivityAt != null && " · "}
                  {option.repo.lastActivityAt != null && <AgoIn at={option.repo.lastActivityAt} text={t("forge.when.updated")} />}
                </span>
              )}
            </>
          : <span className="fgl-repo-option-name">{allReposLabel(kind, t)}</span>}
      </span>
      <span className="fgl-repo-check" aria-hidden="true">{selected && <CheckGlyph />}</span>
    </button>
  );
}

function RepoGlyph() {
  return (
    <svg className="fgl-glyph" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 2.5h8a1 1 0 0 1 1 1v8.5h-8.5a1 1 0 0 0-1 1z" />
      <path d="M3.5 13a1 1 0 0 0 1 1h8v-2" />
      <path d="M6 5.5h4" />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg className="fgl-glyph" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </svg>
  );
}
