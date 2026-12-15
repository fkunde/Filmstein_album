export async function POST() {
  return Response.json(
    {
      success: false,
      code: 'ACCOUNT_DELETION_NOT_AVAILABLE',
      error: 'Direct account deletion is not available. Use POST /api/account/deletion-request to request account deletion.',
    },
    { status: 410 },
  )
}
