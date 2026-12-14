import { randomBytes } from "node:crypto";
import { requireAdminApiAuth } from "@/lib/auth/session";
import { getProjectPermissionContext } from "@/lib/auth/projectPermissions";
import { blinkDb } from "@/lib/blinkDb";
import { rememberBlink } from "@/lib/enqueueBlink";
import { startBlink, enableAutomatic } from "@/lib/automaticBlink";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number, data: unknown = {}) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

async function access(context: Context) {
  const auth = await requireAdminApiAuth();
  if (auth instanceof Response) return auth;
  const { id } = await context.params;
  const p = await getProjectPermissionContext(auth, id);
  if (!p.canManageProject) return reply(403);
  return { id, owner: p.isOwner || p.isSuperAdmin };
}

export async function GET(request: Request, context: Context) {
  const scope = await access(context);
  if (scope instanceof Response) return scope;
  const { id, owner } = scope;
  const revision = new URL(request.url).searchParams.get("revision");
  const data = await blinkDb({ action: "status", id, revision }).catch(
    () => null,
  );
  if (!data) return reply(503);
  rememberBlink(id, data.enabled);
  return reply(200, { ...data, owner, available: !!startBlink()?.ready });
}

export async function POST(request: Request, context: Context) {
  const scope = await access(context);
  if (scope instanceof Response) return scope;
  if (!scope.owner) return reply(403);
  if (
    request.headers.get("content-type") !== "application/json" ||
    request.headers.get("sec-fetch-site") === "cross-site"
  )
    return reply(403);
  const { id } = scope;
  const body = await request.json().catch(() => null);
  if (body?.action === "enable") {
    const service = startBlink();
    if (!service?.ready) return reply(503);
    const hash = service.prefix + randomBytes(32).toString("hex");
    if (!(await enableAutomatic(id, hash).catch(() => false)))
      return reply(503);
    rememberBlink(id, true);
    service.wake();
    return reply(200);
  }
  if (body?.action === "stop" || body?.action === "retry") {
    if (!(await blinkDb({ action: body.action, id }).catch(() => false)))
      return reply(503);
    rememberBlink(id, body.action !== "stop");
    if (body.action === "retry") startBlink()?.wake();
    return reply(200);
  }
  return reply(400);
}
