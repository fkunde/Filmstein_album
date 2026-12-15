"use client";
import { useTranslator } from "@/i18n/client";
import type { Project } from "@/data/mockData";
import ProjectListRow from "@/components/ProjectListRow";

const ProjectGrid = ({
  projects, grid, recent, favorites, onFavorite, onShare,
  isSuperAdmin = false,
  onOpenMigration,
}: {
  favorites: string[]
  onFavorite: (id:string)=>void
  onShare: (project:Project)=>void
  recent: boolean
  grid?: boolean
  projects: Project[]
  isSuperAdmin?: boolean
  onOpenMigration?: (project: Project) => void
}) => {
  const tr = useTranslator();
  if (projects.length === 0) {
    return (
      <div className="px-6 py-24 text-center">
        <p className="text-sm font-medium text-foreground">{tr("No projects yet")}</p>
      </div>
    );
  }

  return (
    <div className={grid ? "grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 lg:gap-x-5 lg:gap-y-8 2xl:grid-cols-5" : "divide-y"}>
      {projects.map((project) => (
        <ProjectListRow
          key={project.id}
          project={project} grid={grid} recent={recent} favorite={favorites.includes(project.id)} onFavorite={onFavorite} onShare={onShare}
          isSuperAdmin={isSuperAdmin}
          onOpenMigration={onOpenMigration}
        />
      ))}
    </div>
  );
};

export default ProjectGrid;
