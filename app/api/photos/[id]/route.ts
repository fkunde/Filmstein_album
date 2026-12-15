import { photoAction } from "@/lib/projectActions";
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return photoAction(req, (await params).id);
}
export const DELETE = PATCH;
