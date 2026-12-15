"use client";

import { useTranslator } from "@/i18n/client";
import { useState } from "react";
import { Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import PublicShareDialog from "@/components/PublicShareDialog";

interface PublicShareButtonProps {
  projectId: string;
  projectName: string;
}

export default function PublicShareButton({ projectId, projectName }: PublicShareButtonProps) {
  const tr = useTranslator();
  const [open, setOpen] = useState(false);
  const sharePath = `/share/${projectId}`;
  const shareUrl = typeof window === "undefined" ? sharePath : `${window.location.origin}${sharePath}`;

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} className="shrink-0">
        <Share2 className="mr-1.5 h-3.5 w-3.5" />{tr("Share")}</Button>
      <PublicShareDialog
        open={open}
        onClose={() => setOpen(false)}
        shareUrl={shareUrl}
        title={projectName}
      />
    </>
  );
}
