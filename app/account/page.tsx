import AccountDeletionRequestPanel from "@/components/AccountDeletionRequestPanel";
import { requireAdminPageAuth } from "@/lib/auth/session";

export default async function AccountPage() {
  const user = await requireAdminPageAuth("/account");
  return <AccountDeletionRequestPanel username={user.username} role={user.role} shortId={user.shortId} />;
}
