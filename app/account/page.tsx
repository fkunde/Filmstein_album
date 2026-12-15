import AccountDeletePanel from "@/components/AccountDeletePanel";
import { requireAdminPageAuth } from "@/lib/auth/session";

export default async function AccountPage() {
  const user = await requireAdminPageAuth("/account");
  return <AccountDeletePanel username={user.username} role={user.role} shortId={user.shortId} />;
}
