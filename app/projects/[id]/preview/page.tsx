import Link from "next/link";
import { getTranslator } from "@/i18n/server";
import ClientGallery from "@/components/ClientGallery";
import { requireAdminPageAuth } from "@/lib/auth/session";

type PageProps = {
  params: Promise<{ id: string }>;
};

/** Preview page at /projects/[id]/preview.
 *  ClientGallery handles its own reactive data fetching from /api/projects/[id]. */
export default async function ProjectPreviewPage({ params }: PageProps) {
  const { id } = await params;
  await requireAdminPageAuth(`/projects/${id}/preview`);
  const tr = await getTranslator();
  return <><Link className="block bg-black px-5 py-3 text-sm text-white" href={`/projects/${id}`}>← {tr("Back to project")}</Link><ClientGallery presentation="preview" isPreview /></>;
}
