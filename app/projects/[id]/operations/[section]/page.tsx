import { notFound } from "next/navigation";
import { requireAdminPageAuth } from "@/lib/auth/session";
import { getProjectPermissionContext } from "@/lib/auth/projectPermissions";
import { supabase } from "@/lib/supabase/server";
import ProjectOperations from "@/components/ProjectOperations";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; section: string }>;
}) {
  const { id, section } = await params;
  const user = await requireAdminPageAuth(
    "/projects/" + id + "/operations/" + section,
  );
  if (section !== "monitor" && section !== "history" && section !== "bin")
    notFound();
  if (!(await getProjectPermissionContext(user, id)).canManageProject)
    notFound();
  const { data } = await supabase
    .from("projects")
    .select("name")
    .eq("id", id)
    .single();
  return (
    <ProjectOperations
      key={id + section}
      id={id}
      name={data?.name}
      section={section}
    />
  );
}
