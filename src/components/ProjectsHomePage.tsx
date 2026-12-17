"use client";

import { useTranslator } from "@/i18n/client";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { Plus, X, LayoutGrid, List, RefreshCw, FolderPlus, Star, Search } from "lucide-react";

import ShareModal from "./ShareModal";
import Navbar from "@/components/Navbar";
import SearchBar from "@/components/SearchBar";
import ProjectGrid from "@/components/ProjectGrid";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ToastProvider";
import CreateProjectDialog from "@/components/CreateProjectDialog";
import ProjectStorageManagementPanel from "@/components/ProjectStorageManagementPanel";
import type { Project } from "@/data/mockData";

export default function ProjectsHomePage() {
  const tr = useTranslator();
  const { toast } = useToast();
  const [favorites, setFavorites] = useState<string[]>([]);
  const [favoriteKey, setFavoriteKey] = useState("");
  const [sharing, setSharing] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [adminRole, setAdminRole] = useState<"super_admin" | "admin" | null>(null);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [selectedMigrationProjectId, setSelectedMigrationProjectId] = useState<string | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  const fetchProjects = useCallback(async (): Promise<Project[]> => {
    const res = await fetch("/api/projects");
    const json: unknown = await res.json();
    if (typeof json !== "object" || json === null) return [];
    const body = json as { success?: boolean; data?: unknown };
    if (!body.success || !Array.isArray(body.data)) throw new Error("Projects unavailable");
    return body.data as Project[];
  }, []);

  const refreshProjects = useCallback(async () => {
    setFailed(false);
    try {
      const mapped = await fetchProjects();
      setProjects(mapped);
    } catch {
      setFailed(true);
    }
  }, [fetchProjects]);

  useEffect(() => {
    let cancelled = false;

    const loadProjects = async () => {
      const [mapped, adminMe] = await Promise.all([
        fetchProjects(),
        fetch("/api/admin/me")
          .then((res) => res.json().catch(() => null))
          .catch(() => null),
      ]);
      if (!cancelled) {
        setProjects(mapped);
        if (adminMe?.data?.id) {
          const key = "snapflare:favorites:" + adminMe.data.id;
          setFavoriteKey(key);
          try {
            const saved = JSON.parse(localStorage.getItem(key) || "[]");
            if (Array.isArray(saved)) {
              setFavorites(saved.filter((id) => typeof id === "string"));
            }
          } catch {
            setFavorites([]);
          }
        }
        setAdminRole(adminMe?.success === true ? adminMe?.data?.role ?? null : null);
        setSelectedMigrationProjectId((current) => {
          if (current && mapped.some((project) => project.id === current)) return current;
          return mapped[0]?.id ?? null;
        });
      }
    };

    void loadProjects()
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchProjects]);

  // Press "/" to focus project search when no input/dialog is active
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        dialogOpen ||
        migrationOpen ||
        sharing
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && target.closest("input, textarea, select, [contenteditable='true']")) return;
      const input = searchWrapRef.current?.querySelector<HTMLInputElement>("input[type='search']");
      if (input) {
        event.preventDefault();
        input.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dialogOpen, migrationOpen, sharing]);

  const [view, setView] = useState("All projects");
  const [grid, setGrid] = useState(true);

  const toggleFavorite = (id: string) => {
    const adding = !favorites.includes(id);
    const next = adding ? [...favorites, id] : favorites.filter((x) => x !== id);
    try {
      if (!favoriteKey) throw new Error();
      localStorage.setItem(favoriteKey, JSON.stringify(next));
      setFavorites(next);
      toast({
        variant: "info",
        title: tr(adding ? "Added to favorites" : "Removed from favorites"),
      });
    } catch {
      toast({ variant: "error", title: tr("Unable to save favorites in this browser.") });
    }
  };

  useEffect(() => {
    if (!migrationOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMigrationOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [migrationOpen]);

  const views = useMemo(
    () => ({
      "All projects": projects,
      "Recently edited": projects
        .filter((p) => p.lastEdited)
        .sort((a, b) => (b.lastEdited ?? 0) - (a.lastEdited ?? 0)),
      Favorites: projects.filter((p) => favorites.includes(p.id)),
    }),
    [projects, favorites],
  );

  const liveCount = useMemo(
    () =>
      projects.filter(
        (p) => (p.publishedCount ?? 0) > 0 && !p.visual_settings?.share_access?.paused,
      ).length,
    [projects],
  );

  const filteredProjects = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    const scoped = views[view as keyof typeof views];
    if (!keyword) return scoped;
    return scoped.filter((project) =>
      [project.name, project.clientName, project.description, project.type]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(keyword)),
    );
  }, [views, searchQuery, view]);

  const pageSize = 15;
  const totalPages = Math.max(1, Math.ceil(filteredProjects.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedProjects = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredProjects.slice(start, start + pageSize);
  }, [filteredProjects, currentPage]);

  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    setPage(1);
  }, []);

  const handleProjectDeleted = useCallback((projectId: string) => {
    setProjects((prev) => prev.filter((item) => item.id !== projectId));
  }, []);

  return (
    <div className="flex min-h-dvh flex-col bg-gallery-paper text-gallery-ink">
      <Navbar
        center={
          <div ref={searchWrapRef}>
            <SearchBar
              placeholder={tr("Search projects...")}
              value={searchQuery}
              onChange={handleSearchChange}
            />
          </div>
        }
        actions={
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            className="landing-button landing-button-sm"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{tr("Create New Project")}</span>
          </button>
        }
      />

      <main className="sf-work studio-container flex-1 pt-7 pb-16 sm:pt-10">
        <section className="min-w-0">
          {/* Header row */}
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div>
              <h1 className="text-2xl font-semibold leading-none tracking-[-0.03em] text-gallery-ink sm:text-[2rem]">
                {tr("Projects")}
              </h1>
            </div>
            {!loading && !failed ? (
              <p className="text-sm text-gallery-stone tabular-nums">
                {tr("{count} projects").replace("{count}", String(projects.length))} ·{" "}
                <span className="inline-flex items-center gap-1.5 text-gallery-ink">
                  <span
                    className={`size-1.5 rounded-full ${
                      liveCount > 0 ? "bg-tech-blue" : "bg-gallery-line"
                    }`}
                    aria-hidden="true"
                  />
                  {tr("{count} published").replace("{count}", String(liveCount))}
                </span>
              </p>
            ) : null}
          </div>

          {/* Mobile search bar */}
          <div className="mt-4 sm:hidden">
            <SearchBar
              placeholder={tr("Search projects...")}
              value={searchQuery}
              onChange={handleSearchChange}
            />
          </div>

          {/* Filter tabs + grid/list switcher */}
          <div className="mt-5 mb-6 flex items-end justify-between gap-4 border-b border-gallery-line">
            <nav
              aria-label={tr("Projects")}
              role="tablist"
              className="-mb-px flex min-w-0 gap-5 overflow-x-auto sm:gap-7"
            >
              {Object.entries(views).map(([key, items]) => {
                const isSelected = view === key;
                const count = isSelected ? filteredProjects.length : items.length;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => {
                      setView(key);
                      setPage(1);
                    }}
                    className={`group inline-flex shrink-0 cursor-pointer items-center gap-2 border-b-2 pb-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue ${
                      isSelected
                        ? "border-tech-blue text-gallery-ink"
                        : "border-transparent text-gallery-stone hover:text-gallery-ink"
                    }`}
                  >
                    <span>{tr(key)}</span>
                    <span
                      className={`rounded-sm px-1.5 py-0.5 text-xs tabular-nums transition-colors ${
                        isSelected
                          ? "bg-tech-blue-soft text-tech-blue"
                          : "bg-gallery-paper-deep text-gallery-stone"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </nav>

            <div
              className="mb-2 flex shrink-0 rounded-sm border border-gallery-line bg-gallery-surface p-0.5"
              role="group"
              aria-label={tr("View")}
            >
              {([true, false] as const).map((mode) => (
                <button
                  key={String(mode)}
                  type="button"
                  title={tr(mode ? "Grid" : "List")}
                  aria-label={tr(mode ? "Grid" : "List")}
                  aria-pressed={grid === mode}
                  onClick={() => setGrid(mode)}
                  className={`grid size-8 cursor-pointer place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue ${
                    grid === mode
                      ? "bg-tech-blue-soft text-tech-blue"
                      : "text-gallery-stone hover:text-gallery-ink"
                  }`}
                >
                  {mode ? (
                    <LayoutGrid size={16} strokeWidth={1.7} aria-hidden="true" />
                  ) : (
                    <List size={17} strokeWidth={1.7} aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* Content states */}
          {loading ? (
            <div
              aria-busy="true"
              aria-label={tr("Loading…")}
              className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-x-5 sm:gap-y-7"
            >
              {Array.from({ length: 10 }).map((_, idx) => (
                <div key={idx} className="space-y-2">
                  <div className="sf-skeleton aspect-square w-full rounded-md" />
                  <div className="sf-skeleton h-4 w-3/4 rounded-sm" />
                  <div className="sf-skeleton h-3 w-1/2 rounded-sm" />
                </div>
              ))}
            </div>
          ) : failed ? (
            <div
              role="alert"
              className="mx-auto my-12 max-w-md rounded-lg border border-destructive/25 bg-gallery-surface p-6 text-center shadow-sm"
            >
              <p className="text-base font-semibold text-gallery-ink">
                {tr("Could not load projects.")}
              </p>
              <p className="mt-1.5 text-sm text-gallery-stone">
                {tr("Check your connection and try again.")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={() => {
                  setLoading(true);
                  void refreshProjects().finally(() => setLoading(false));
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                {tr("Retry")}
              </Button>
            </div>
          ) : !pagedProjects.length ? (
            <div className="mx-auto my-14 max-w-md rounded-lg border border-dashed border-gallery-line bg-gallery-surface/60 px-6 py-12 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-md bg-tech-blue-soft text-tech-blue">
                {searchQuery ? (
                  <Search size={19} strokeWidth={1.6} aria-hidden="true" />
                ) : view === "Favorites" ? (
                  <Star size={19} strokeWidth={1.6} aria-hidden="true" />
                ) : (
                  <FolderPlus size={19} strokeWidth={1.6} aria-hidden="true" />
                )}
              </div>
              <p className="mt-4 text-base font-semibold tracking-[-0.015em] text-gallery-ink">
                {searchQuery
                  ? tr("No matching projects")
                  : view === "Favorites"
                    ? tr("No starred projects yet")
                    : tr("No projects yet")}
              </p>
              <p className="mt-1.5 text-sm text-gallery-stone text-pretty">
                {searchQuery
                  ? tr("Try another search or switch back to all projects.")
                  : view === "Favorites"
                    ? tr("Star a project to save it here.")
                    : tr("Create your first project to upload, retouch, and share a gallery.")}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {searchQuery ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleSearchChange("")}
                  >
                    {tr("Clear filters")}
                  </Button>
                ) : view !== "All projects" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setView("All projects")}
                  >
                    {tr("All projects")}
                  </Button>
                ) : (
                  <Button type="button" size="sm" onClick={() => setDialogOpen(true)}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    {tr("Create New Project")}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <ProjectGrid
              recent={view === "Recently edited"}
              grid={grid}
              favorites={favorites}
              onFavorite={toggleFavorite}
              onShare={setSharing}
              onDeleted={handleProjectDeleted}
              projects={pagedProjects}
              isSuperAdmin={adminRole === "super_admin"}
              onOpenMigration={(project) => {
                setSelectedMigrationProjectId(project.id);
                setMigrationOpen(true);
              }}
            />
          )}

          {totalPages > 1 ? (
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-md border border-gallery-line bg-gallery-surface px-4 py-3">
              <p className="text-sm text-gallery-stone tabular-nums">
                {tr("Page {page} of {total}")
                  .replace("{page}", String(currentPage))
                  .replace("{total}", String(totalPages))}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage <= 1}
                >
                  {tr("Previous")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage >= totalPages}
                >
                  {tr("Next")}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      </main>

      {sharing ? (
        <ShareModal
          open
          projectId={sharing.id}
          projectName={sharing.name}
          projectDescription={sharing.description}
          projectCoverUrl={sharing.cover_url}
          shareCardTitle={sharing.visual_settings?.share_card?.title}
          shareCardSubtitle={sharing.visual_settings?.share_card?.subtitle}
          onClose={() => setSharing(null)}
          onSaved={() => void refreshProjects()}
        />
      ) : null}

      <CreateProjectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSuccess={() => void refreshProjects()}
      />

      {migrationOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gallery-night/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMigrationOpen(false);
          }}
        >
          <div className="sf-dialog-in flex h-[min(90dvh,880px)] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-gallery-line bg-gallery-surface shadow-float">
            <div className="flex items-center justify-between border-b border-gallery-line px-5 py-4">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gallery-ink">{tr("Migration")}</h2>
                <p className="truncate text-sm text-gallery-stone">
                  {projects.find((project) => project.id === selectedMigrationProjectId)?.name ||
                    tr("Selected project")}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={tr("Close")}
                onClick={() => setMigrationOpen(false)}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6">
              {selectedMigrationProjectId ? (
                <ProjectStorageManagementPanel
                  projectId={selectedMigrationProjectId}
                  projectName={
                    projects.find((project) => project.id === selectedMigrationProjectId)?.name
                  }
                />
              ) : (
                <div className="rounded-md border border-dashed border-gallery-line p-8 text-sm text-gallery-stone">
                  {tr("No project selected.")}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
