import { getTranslator } from "@/i18n/server";
import Link from "next/link";
import { requireAdminPageAuth } from "@/lib/auth/session";

/** Placeholder until the editor workspace is migrated. */
export default async function EditorPage() {
  const tr = await getTranslator();
  await requireAdminPageAuth("/editor");

  return (
    <div className="container py-8 space-y-4">
      <Link href="/dashboard" className="text-sm text-muted-foreground hover:text-foreground">{tr("← Back to Projects")}</Link>
      <h1 className="text-2xl font-bold text-foreground">{tr("Editor")}</h1>
      <p className="text-sm text-muted-foreground">{tr("Editor workspace is not available yet.")}</p>
    </div>
  );
}
