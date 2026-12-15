"use client";

import { FolderOpen, ChevronRight, ChevronDown, Image as ImageIcon, EyeOff, Lock, Printer, Upload } from "lucide-react";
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

const AlbumTree = ({ albums, activeAlbumId, onSelect, depth = 0, expandedIds, onToggle }: AlbumTreeProps) => {
  const tr = useTranslator();
  return (
    <div className="space-y-0.5">
      {albums.map((album) => {
        const hasChildren = album.children && album.children.length > 0;
        const isExpanded = expandedIds?.has(album.id);
        const isActive = activeAlbumId === album.id;

        return (
          <div key={album.id}>
            <div
              data-drop-album={album.id}
              className={`flex w-full items-center gap-1 rounded-md pr-2 text-sm transition-colors data-[dragover=true]:bg-blue-100 data-[dragover=true]:text-blue-800 data-[dragover=true]:ring-2 data-[dragover=true]:ring-inset data-[dragover=true]:ring-blue-500 ${isActive ? "bg-primary/10 text-primary font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
              style={{ paddingLeft: 8 + depth * 16 }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle?.(album.id);
                  }}
                  aria-expanded={!!isExpanded} aria-label={album.name} className="shrink-0"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="w-3.5" />
              )}
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left" onClick={()=>onSelect(album.id)}>
              {album.id === "all" ? (
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
              ) : album.kind === 'print' ? (
                <Printer className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">{album.id==="all"?tr("All Photos"):album.name}</span>
              {album.id !== 'all' && album.customerUploadEnabled ? <Upload className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
              {album.id !== 'all' && album.accessMode === 'password_protected' ? <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
              {album.id !== 'all' && album.accessMode === 'hidden' ? <EyeOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
              <span className="ml-auto text-xs text-muted-foreground">{album.photoCount}</span>
              </button>
            </div>
            {hasChildren && isExpanded && (
              <AlbumTree
                albums={album.children!}
                activeAlbumId={activeAlbumId}
                onSelect={onSelect}
                depth={depth + 1}
                expandedIds={expandedIds}
                onToggle={onToggle}
              />
            )}
          </div>
        );
      })}
    </div>
  );
};

export default AlbumTree;
