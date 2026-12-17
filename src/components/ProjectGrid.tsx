"use client";

import type { Project } from "@/data/mockData";
import ProjectListRow from "@/components/ProjectListRow";

const ProjectGrid = ({
  projects,
  grid,
  recent,
  favorites,
  onFavorite,
  onShare,
  onDeleted,
  isSuperAdmin = false,
  onOpenMigration,
}: {
  favorites: string[];
  onFavorite: (id: string) => void;
  onShare: (project: Project) => void;
  onDeleted?: (id: string) => void;
  recent: boolean;
  grid?: boolean;
  projects: Project[];
  isSuperAdmin?: boolean;
  onOpenMigration?: (project: Project) => void;
}) => {
  if (!grid) {
    return (
      <ul className="border-t border-gallery-line" data-testid="project-list">
        {projects.map((project) => (
          <ProjectListRow
            key={project.id}
            project={project}
            grid={false}
            recent={recent}
            favorite={favorites.includes(project.id)}
            onFavorite={onFavorite}
            onShare={onShare}
            onDeleted={onDeleted}
            isSuperAdmin={isSuperAdmin}
            onOpenMigration={onOpenMigration}
          />
        ))}
      </ul>
    );
  }

  return (
    <div
      className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-x-5 sm:gap-y-7"
      data-testid="project-grid"
    >
      {projects.map((project) => (
        <ProjectListRow
          key={project.id}
          project={project}
          grid
          recent={recent}
          favorite={favorites.includes(project.id)}
          onFavorite={onFavorite}
          onShare={onShare}
          onDeleted={onDeleted}
          isSuperAdmin={isSuperAdmin}
          onOpenMigration={onOpenMigration}
        />
      ))}
    </div>
  );
};

export default ProjectGrid;
