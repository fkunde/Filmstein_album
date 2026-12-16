"use client";

import { useTranslator } from "@/i18n/client";
import { useEffect, useState, useCallback, useMemo } from "react";
import { Plus, X, LayoutGrid, List } from "lucide-react";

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
  const [favorites,setFavorites] = useState<string[]>([]);
  const [favoriteKey,setFavoriteKey] = useState("");
  const [sharing,setSharing] = useState<Project | null>(null);
  const [loading,setLoading] = useState(true);
  const [failed,setFailed] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [adminRole, setAdminRole] = useState<"super_admin" | "admin" | null>(null);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [selectedMigrationProjectId, setSelectedMigrationProjectId] = useState<string | null>(null);

  const fetchProjects = useCallback(async (): Promise<Project[]> => {
    const res = await fetch("/api/projects");
    const json: unknown = await res.json();
    if (typeof json !== "object" || json === null) return [];
    const body = json as { success?: boolean; data?: unknown };
    if (!body.success || !Array.isArray(body.data)) throw new Error("Projects unavailable");
    return body.data as Project[];
  }, []);

  const refreshProjects = useCallback(async () => {
    const mapped = await fetchProjects();
    setProjects(mapped);
  }, [fetchProjects]);

  useEffect(() => {
    let cancelled = false;

    const loadProjects = async () => {
      const [mapped, adminMe] = await Promise.all([
        fetchProjects(),
        fetch('/api/admin/me').then((res) => res.json().catch(() => null)).catch(() => null),
      ]);
      if (!cancelled) {
        setProjects(mapped);
        if(adminMe?.data?.id){
          const key = "snapflare:favorites:"+adminMe.data.id;
          setFavoriteKey(key);
          try {
            const saved = JSON.parse(localStorage.getItem(key) || "[]");
            if(Array.isArray(saved)) setFavorites(saved.filter(id=>typeof id==="string"));
          } catch { setFavorites([]); }
        }
        setAdminRole(adminMe?.success === true ? adminMe?.data?.role ?? null : null);
        setSelectedMigrationProjectId((current) => {
          if (current && mapped.some((project) => project.id === current)) return current;
          return mapped[0]?.id ?? null;
        });
      }
    };

    void loadProjects().catch(()=>{if(!cancelled)setFailed(true)}).finally(()=>{if(!cancelled)setLoading(false)});

    return () => {
      cancelled = true;
    };
  }, [fetchProjects]);

  const [view,setView] = useState("All projects");
  const [grid, setGrid] = useState(true);
  const toggleFavorite = (id:string) => {
    const adding = !favorites.includes(id);
    const next = adding ? [...favorites,id] : favorites.filter(x=>x!==id);
    try {
      if(!favoriteKey) throw new Error();
      localStorage.setItem(favoriteKey,JSON.stringify(next));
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
  const views = useMemo(()=>({
    "All projects": projects,
    "Recently edited": projects.filter(p=>p.lastEdited).sort((a,b)=>(b.lastEdited??0)-(a.lastEdited??0)),
    "Favorites": projects.filter(p=>favorites.includes(p.id)),
  }),[projects,favorites]);
  const filteredProjects = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    const scoped = views[view as keyof typeof views];
    if (!keyword) return scoped;
    return scoped.filter((project) =>
      [project.name, project.clientName, project.description, project.type]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(keyword))
    );
  }, [views, searchQuery, view]);

  const pageSize = 12;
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

  return (
    <div className="min-h-screen bg-surface">
      <Navbar />
      <main className="sf-work mx-auto max-w-[1680px] px-4 py-5 sm:px-7 lg:px-9 lg:py-8">
        <section className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="mr-auto text-xl font-semibold tracking-tight sm:text-2xl">{tr("Projects")}</h1>
            <div className="order-last w-full sm:order-none sm:w-64">
              <SearchBar placeholder={tr("Search projects...")} value={searchQuery} onChange={handleSearchChange} />
            </div>
            <Button onClick={() => setDialogOpen(true)}><Plus className="mr-1.5 h-4 w-4"/>{tr("Create New Project")}</Button>
          </div>
          <div className="mb-5 mt-3 flex items-center justify-between gap-2 border-b">
            <nav aria-label={tr("Projects")} className="flex gap-4 overflow-auto sm:gap-7">
              {Object.entries(views).map(([key,items]) => (
                <button key={key} aria-pressed={view===key} onClick={()=>{setView(key);setPage(1)}}
                  className="whitespace-nowrap border-b-2 border-transparent py-3 text-sm text-muted-foreground aria-pressed:border-foreground aria-pressed:font-medium aria-pressed:text-foreground">
                  {tr(key)}<span className="ml-1.5 hidden text-xs tabular-nums text-muted-foreground sm:inline">{view===key?filteredProjects.length:items.length}</span>
                </button>
              ))}
            </nav>
            <div className="flex shrink-0 gap-1">
              {[true,false].map(mode=><button key={String(mode)} title={tr(mode?"Grid":"List")} aria-label={tr(mode?"Grid":"List")} aria-pressed={grid===mode} onClick={()=>setGrid(mode)}
                className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-muted aria-pressed:bg-secondary aria-pressed:text-foreground">
                  {mode?<LayoutGrid size={17}/>:<List size={18}/>}
              </button>)}
            </div>
          </div>
        {loading ? (
          <div aria-busy="true" aria-label={tr("Loading…")} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="sf-skeleton aspect-[4/3] w-full" />
                <div className="space-y-2 p-4">
                  <div className="sf-skeleton h-4 w-2/3 rounded" />
                  <div className="sf-skeleton h-3 w-1/2 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : failed ? <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-6 text-center text-sm text-destructive">{tr("Could not load projects.")}</p> : !pagedProjects.length && (searchQuery || view!=="All projects") ? <p className="py-16 text-center text-muted-foreground">{tr(view==="Favorites" && !searchQuery?"Star a project to save it here.":"No matching projects")}</p> : <ProjectGrid recent={view==="Recently edited"} grid={grid} favorites={favorites} onFavorite={toggleFavorite} onShare={setSharing}
          projects={pagedProjects}
          isSuperAdmin={adminRole === 'super_admin'}
          onOpenMigration={(project) => {
            setSelectedMigrationProjectId(project.id);
            setMigrationOpen(true);
          }}
        />}
        {totalPages > 1 && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-sm text-muted-foreground">{tr("Page {page} of {total}").replace("{page}", String(currentPage)).replace("{total}", String(totalPages))}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={currentPage <= 1}>{tr("Previous")}</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage >= totalPages}>{tr("Next")}</Button>
          </div>
        </div>}
        </section>
      </main>

      {sharing && <ShareModal open projectId={sharing.id} projectName={sharing.name}
        projectDescription={sharing.description} projectCoverUrl={sharing.cover_url}
        shareCardTitle={sharing.visual_settings?.share_card?.title}
        shareCardSubtitle={sharing.visual_settings?.share_card?.subtitle}
        onClose={()=>setSharing(null)} onSaved={()=>void refreshProjects()} />}
      <CreateProjectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSuccess={refreshProjects}
      />

      {migrationOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMigrationOpen(false);
          }}
        >
          <div className="sf-dialog-in flex h-[min(90vh,880px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">{tr("Migration")}</h2>
                <p className="text-sm text-muted-foreground">
                  {projects.find((project) => project.id === selectedMigrationProjectId)?.name || 'Selected project'}
                </p>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setMigrationOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-5">
              {selectedMigrationProjectId ? (
                <ProjectStorageManagementPanel
                  projectId={selectedMigrationProjectId}
                  projectName={projects.find((project) => project.id === selectedMigrationProjectId)?.name}
                />
              ) : (
                <div className="rounded-lg border border-dashed border-border p-8 text-sm text-muted-foreground">{tr("No project selected.")}</div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
