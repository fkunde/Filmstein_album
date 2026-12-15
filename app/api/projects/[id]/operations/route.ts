import { processDirectUploadSession } from "@/lib/uploadDirect";
import { photoAction } from "@/lib/projectActions";
import { supabase } from "@/lib/supabase/server";
import { requireAdminApiAuth } from "@/lib/auth/session";
import { getProjectPermissionContext } from "@/lib/auth/projectPermissions";
type Context = { params: Promise<{ id: string }> };
export async function POST(req: Request, { params }: Context) {
  const { id } = await params;
  const retry = new URL(req.url).searchParams.get("retry");
  if (!retry) return photoAction(req, undefined, id);
  const auth = await requireAdminApiAuth();
  if (auth instanceof Response) return auth;
  if (!(await getProjectPermissionContext(auth, id)).canManageProject)
    return Response.json({}, { status: 403 });
  const { error } = await supabase.rpc("retry_project_upload", {
    p_project: id,
    p_session: retry,
    p_actor: auth.username,
  });
  if (error) return Response.json({}, { status: 409 });
  try {
    const result = await processDirectUploadSession(retry);
    return Response.json(
      { success: result.success },
      { status: result.success ? 200 : 409 },
    );
  } catch {
    return Response.json({}, { status: 409 });
  }
}
export async function GET(req: Request, { params }: Context) {
  const auth = await requireAdminApiAuth();
  if (auth instanceof Response) return auth;
  const { id } = await params;
  if (!(await getProjectPermissionContext(auth, id)).canManageProject)
    return Response.json({}, { status: 403 });
  const args = new URL(req.url).searchParams;
  const page = Number(args.get("page"));
  if (!Number.isSafeInteger(page) || page < 0)
    return Response.json({}, { status: 400 });
  let query = supabase
    .from("project_events")
    .select(
      "id,actor,action,photo_id,file_name,version_no,created_at,restored_at",
      { count: "exact" },
    )
    .eq("project_id", id);
  if (args.get("bin") === "1")
    query = query.eq("action", "trash").is("restored_at", null);
  const action = args.get("action");
  const search = args.get("search")?.trim();
  if (action) query = query.eq("action", action);
  if (search) {
    if (search.length > 120) return Response.json({}, { status: 400 });
    const column = args.get("field") === "actor" ? "actor" : "file_name";
    query = query.ilike(column, "%" + search.replace(/[\\%_]/g, "\\$&") + "%");
  }
  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id")
    .range(page * 30, page * 30 + 29);
  if (error) return Response.json({}, { status: 503 });
  return Response.json(
    { rows: data, count },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
