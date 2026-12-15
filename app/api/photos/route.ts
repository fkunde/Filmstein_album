import { photoAction } from "@/lib/projectActions";
export const PATCH = (req: Request) => photoAction(req);
export const DELETE = PATCH;
