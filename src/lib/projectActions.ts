import { executePhotoActionDirect } from '@/lib/photoActionDirect';
import { invalidateProjectReadCaches } from "@/lib/projectReadCache";
import { supabase } from "@/lib/supabase/server";
import { requireAdminApiAuth } from "@/lib/auth/session";
import { getProjectPermissionContext } from "@/lib/auth/projectPermissions";

export async function photoAction(
  req: Request,
  id?: string,
  restoreProject?: string,
) {
  const auth = await requireAdminApiAuth();
  if (auth instanceof Response) return auth;
  const invalid = () =>
    Response.json(
      { success: false, error: "Invalid operation" },
      { status: 400 },
    );
  const body =
    id && req.method === "DELETE"
      ? Object.fromEntries(new URL(req.url).searchParams)
      : await req.json().catch(() => null);
  if (!body) return invalid();
  // Each bin entry addresses one removal, including separate versions of the same photo.
  const entries = restoreProject ? body.entries : undefined;
  if (
    entries !== undefined &&
    (!Array.isArray(entries) ||
      entries.length > 30 ||
      entries.some((row) => typeof row?.event !== "string" || !row.event) ||
      new Set(entries.map((row) => row.event)).size !== entries.length)
  )
    return invalid();
  const ids: string[] = entries
    ? entries.map((row: { photo: string }) => row.photo)
    : id
      ? [id]
      : body.photoIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 10000 ||
    (!entries && new Set(ids).size !== ids.length) ||
    ids.some((i) => typeof i !== "string" || !i)
  )
    return invalid();
  const { data, error } = await supabase
    .from("photos")
    .select("project_id")
    .eq("global_photo_id", ids[0])
    .maybeSingle();
  if (
    error ||
    !data ||
    (restoreProject && restoreProject !== data.project_id) ||
    !(await getProjectPermissionContext(auth, data.project_id)).canManageProject
  )
    return Response.json({ success: false }, { status: 403 });
  const action = restoreProject
    ? "restore"
    : req.method === "DELETE"
      ? "trash"
      : typeof body.isPublished === "boolean"
        ? body.isPublished
          ? "publish"
          : "unpublish"
        : "move";
  if (action === "move" && body.folderId === undefined) return invalid();
  if (
    action === "trash" &&
    !["current-version", "all-versions"].includes(body.mode)
  )
    return invalid();
  const items = ids.map((photo, index) => ({
    photo,
    event: restoreProject ? (entries?.[index].event ?? body.event) : undefined,
    version:
      action === "trash" && body.mode === "current-version"
        ? Number(id ? body.versionNo : body.versionNoByPhotoId?.[photo])
        : null,
  }));
  if (
    items.some(
      (i) =>
        i.version !== null &&
        (!Number.isSafeInteger(i.version) || i.version < 1),
    )
  )
    return invalid();
  const folderArg = action === "move" && body.folderId !== "null" ? body.folderId : null;
  const result = process.env.SNAPFLARE_DATABASE_MODE === 'postgres'
    ? await executePhotoActionDirect({project:data.project_id,actor:auth.username,action,items,folder:folderArg}).then(() => ({error:null})).catch(() => ({error:{code:'ACTION_FAILED'}}))
    : await supabase.rpc("project_photo_action", {p_project:data.project_id,p_actor:auth.username,p_action:action,p_items:items,p_folder:folderArg});
  // Older databases can still publish/move, but must never fall back to hard deletion.
  if (result.error?.code === "PGRST202" && req.method === "PATCH") {
    const folder = body.folderId === "null" ? null : body.folderId;
    if (action === "move" && folder !== null) {
      const check = await supabase
        .from("project_folders")
        .select("id")
        .eq("id", folder)
        .eq("project_id", data.project_id)
        .maybeSingle();
      if (!check.data) return invalid();
    }
    const fields =
      action === "move"
        ? { folder_id: folder }
        : { is_published: body.isPublished };
    const changed = await supabase
      .from("photos")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("project_id", data.project_id)
      .is("metadata->>bin_id", null)
      .in("global_photo_id", ids)
      .select("global_photo_id");
    if (changed.data?.length === ids.length)
      return Response.json({ success: true });
  }
  if (result.error)
    return Response.json(
      { success: false, error: "Operation unavailable" },
      { status: 409 },
    );
  if (action === "restore") {
    // The existing recycle-bin RPC restores visibility of file rows, but leaves
    // the active preview pointer at the pre-restore file. Reconcile AI versions.
    for (const photoId of new Set(ids)) {
      const { data: display, error: fileError } = await supabase.from("photo_files")
        .select("id, version_no, processing_meta").eq("photo_id", photoId)
        .eq("branch_type", "display").is("processing_meta->>bin_id", null)
        .order("version_no", { ascending: false }).limit(1).maybeSingle();
      if (fileError) throw fileError;
      const meta = display?.processing_meta;
      if (!display || meta?.derived_from !== "ai_retouch") continue;
      const {data: photo, error: readError} = await supabase.from("photos")
        .select("metadata,updated_at").eq("project_id", data.project_id)
        .eq("global_photo_id", photoId).single();
      if (readError) throw readError;
      const {error: syncError} = await supabase.from("photos").update({
        retouched_file_id: display.id,
        metadata: {...photo.metadata, ai_retouch: {...meta, version_no: display.version_no}},
        updated_at: new Date().toISOString(),
      }).eq("global_photo_id", photoId).eq("project_id", data.project_id).eq("updated_at", photo.updated_at);
      if (syncError) throw syncError;
    }
  }
  invalidateProjectReadCaches(data.project_id);
  return Response.json({ success: true });
}
