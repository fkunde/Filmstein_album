"use client";

import {
  FolderOpen,
  ChevronRight,
  ChevronDown,
  Image as ImageIcon,
  EyeOff,
  Lock,
  Printer,
  Upload,
} from "lucide-react";
import { useTranslator } from "@/i18n/client";
import type { Album } from "@/data/mockData";

interface AlbumTreeProps {
  albums: Album[];
  activeAlbumId: string;
  onSelect: (id: string) => void;
  depth?: number;
  expandedIds?: Set<string>;
  onToggle?: (id: string) => void;
}

const AlbumTree = ({
  albums,
  activeAlbumId,
  onSelect,
  depth = 0,
  expandedIds,
  onToggle,
}: AlbumTreeProps) => {
  const tr = useTranslator();
  return (
    <div className={depth > 0 ? "ml-3.5 space-y-0.5 border-l border-gallery-line pl-1.5" : "space-y-0.5"}>
      {albums.map((album) => {
        const hasChildren = album.children && album.children.length > 0;
        const isExpanded = expandedIds?.has(album.id);
        const isActive = activeAlbumId === album.id;

        return (
          <div key={album.id}>
            <div
              data-drop-album={album.id}
              className={`flex min-h-9 w-full items-center gap-1 rounded-sm px-1.5 text-[13px] transition-colors data-[dragover=true]:bg-tech-blue-soft data-[dragover=true]:text-tech-blue data-[dragover=true]:ring-2 data-[dragover=true]:ring-inset data-[dragover=true]:ring-tech-blue ${
                isActive
                  ? "bg-tech-blue-soft font-medium text-tech-blue"
                  : "font-medium text-gallery-stone hover:bg-gallery-paper-deep hover:text-gallery-ink"
              }`}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle?.(album.id);
                  }}
                  aria-expanded={!!isExpanded}
                  aria-label={album.name}
                  className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm hover:bg-black/5"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="w-2 shrink-0" />
              )}

              <button
                type="button"
                aria-current={isActive ? "true" : undefined}
                className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pr-1 text-left"
                onClick={() => onSelect(album.id)}
              >
                {album.id === "all" ? (
                  <ImageIcon className="h-4 w-4 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                ) : album.kind === "print" ? (
                  <Printer className="h-4 w-4 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                ) : (
                  <FolderOpen className="h-4 w-4 shrink-0" strokeWidth={1.6} aria-hidden="true" />
                )}
                <span className="truncate">{album.id === "all" ? tr("All Photos") : album.name}</span>
                {album.id !== "all" && album.customerUploadEnabled ? (
                  <Upload
                    className="h-3.5 w-3.5 shrink-0 opacity-70"
                    aria-label={tr("Allow customer upload")}
                  />
                ) : null}
                {album.id !== "all" && album.accessMode === "password_protected" ? (
                  <Lock
                    className="h-3.5 w-3.5 shrink-0 opacity-70"
                    aria-label={tr("Password required")}
                  />
                ) : null}
                {album.id !== "all" && album.accessMode === "hidden" ? (
                  <EyeOff
                    className="h-3.5 w-3.5 shrink-0 opacity-70"
                    aria-label={tr("hidden")}
                  />
                ) : null}
                <span className="ml-auto shrink-0 text-xs tabular-nums opacity-75">
                  {album.photoCount}
                </span>
              </button>
            </div>

            {hasChildren && isExpanded ? (
              <AlbumTree
                albums={album.children!}
                activeAlbumId={activeAlbumId}
                onSelect={onSelect}
                depth={depth + 1}
                expandedIds={expandedIds}
                onToggle={onToggle}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export default AlbumTree;
